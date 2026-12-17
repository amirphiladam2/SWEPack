import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from './email.service';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { LoginDto } from './dto/login.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { FirebaseAdminService } from './firebase-admin.service';

export const ACCOUNT_DELETION_RECOVERY_TTL_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_DELETION_LOCK_MS = 2 * 60 * 1000;
const ADMIN_DELETION_ADVISORY_LOCK_KEY = 739104218;

type AccountDeletionRecoveryStatus =
  'STARTED' | 'FIREBASE_DELETED' | 'COMPLETED';

export type AccountDeletionCompletionResult = {
  deleted: true;
  message: string;
  alreadyCompleted?: boolean;
};

type DeletionTargetUser = {
  id: string;
  email: string | null;
  role: string;
  firebaseUid: string | null;
};

type AccountDeletionRecoveryRecord = {
  id: string;
  userId: string;
  firebaseUid: string | null;
  email: string | null;
  userRole: string;
  status: AccountDeletionRecoveryStatus;
  expiresAt: Date;
  lockUntil: Date;
};

type TransactionPrisma = Pick<
  PrismaService,
  'user' | 'accountDeletionRecovery'
> & {
  acquireAdvisoryXactLock: (lockKey: number) => Promise<void>;
};

function hashRecoveryToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function normalizeIdentityEmail(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase();
}

function formatSafeDeletionError(error: unknown): string {
  const raw =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : 'Account deletion failed.';

  const sanitized = raw
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+/g, '[REDACTED_URL]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(
      /\b(password|secret|token|apikey|api_key)\s*[:=]\s*\S+/gi,
      '$1=[REDACTED]',
    )
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[REDACTED_EMAIL]')
    .replace(/\s+/g, ' ')
    .trim();

  if (!sanitized) {
    return 'Account deletion failed.';
  }

  return sanitized.slice(0, 300);
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly deletingUserIds = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly emailService: EmailService,
    private readonly firebaseAdmin: FirebaseAdminService,
  ) {}

  async login({ email, password }: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: email.trim().toLowerCase() },
    });
    if (
      !user ||
      !user.password ||
      !(await bcrypt.compare(password, user.password))
    ) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    if (!user.email) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const migration = await this.firebaseAdmin.createLegacyMigrationToken({
      uid: user.id,
      email: user.email,
      password,
      displayName: user.name,
    });
    if (user.firebaseUid !== migration.uid) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { firebaseUid: migration.uid },
      });
    }

    return {
      customToken: migration.customToken,
    };
  }

  async exchangeFirebaseToken(idToken: string) {
    const decoded = await this.firebaseAdmin.verifyIdToken(idToken);
    const email =
      typeof decoded.email === 'string'
        ? decoded.email.trim().toLowerCase()
        : null;
    if (!email) {
      throw new UnauthorizedException(
        'A verified email address is required to use SWEPack.',
      );
    }

    let user = await this.prisma.user.findUnique({
      where: { firebaseUid: decoded.uid },
    });
    if (!user) {
      if (decoded.email_verified !== true) {
        throw new UnauthorizedException(
          'Verify your email address before signing in.',
        );
      }

      const existingUser = await this.prisma.user.findUnique({
        where: { email },
      });
      if (existingUser) {
        if (
          existingUser.firebaseUid &&
          existingUser.firebaseUid !== decoded.uid
        ) {
          throw new ConflictException(
            'This email is linked to a different Firebase account.',
          );
        }
        user = await this.prisma.user.update({
          where: { id: existingUser.id },
          data: {
            firebaseUid: decoded.uid,
            tokenVersion: { increment: 1 },
          },
        });
      } else {
        user = await this.prisma.user.create({
          data: {
            name:
              typeof decoded.name === 'string' && decoded.name.trim()
                ? decoded.name.trim().slice(0, 100)
                : email.split('@')[0],
            email,
            firebaseUid: decoded.uid,
          },
        });
      }
    } else if (decoded.email_verified === true && user.email !== email) {
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: { email },
      });
    }

    if (user.password) {
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: user.id },
          data: {
            password: null,
            tokenVersion: { increment: 1 },
          },
        }),
        this.prisma.passwordResetToken.deleteMany({
          where: { userId: user.id },
        }),
      ]);
      user = {
        ...user,
        password: null,
        tokenVersion: user.tokenVersion + 1,
      };
    }

    const accessToken = await this.createAccessToken(user);
    return {
      accessToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        githubConnected: false,
      },
    };
  }

  createAccessToken(user: {
    id: string;
    name: string;
    email: string | null;
    role: string;
    tokenVersion: number;
  }) {
    return this.jwtService.signAsync({
      sub: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
      tokenVersion: user.tokenVersion,
    });
  }

  async logout(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
    return { message: 'You have been signed out.' };
  }

  private async assertAdminDeletionAllowed(
    tx: TransactionPrisma,
    userId: string,
    role: string,
    now: Date,
  ): Promise<void> {
    if (role !== 'ADMIN') {
      return;
    }

    await tx.acquireAdvisoryXactLock(ADMIN_DELETION_ADVISORY_LOCK_KEY);

    const adminCount = await tx.user.count({
      where: { role: 'ADMIN' },
    });
    const activeOtherAdminDeletions = await tx.accountDeletionRecovery.count({
      where: {
        userRole: 'ADMIN',
        userId: { not: userId },
        OR: [
          { status: 'FIREBASE_DELETED' },
          { status: 'STARTED', lockUntil: { gt: now } },
        ],
      },
    });

    if (adminCount - activeOtherAdminDeletions <= 1) {
      throw new ConflictException(
        'Cannot delete the sole remaining administrator account.',
      );
    }
  }

  async prepareAccountDeletionRecovery(
    userId: string,
    confirmed: boolean,
    now = new Date(),
  ): Promise<{ recoveryToken: string; expiresAt: Date }> {
    if (confirmed !== true) {
      throw new BadRequestException(
        'You must explicitly confirm permanent account deletion.',
      );
    }

    const recoveryToken = randomBytes(32).toString('base64url');
    const tokenHash = hashRecoveryToken(recoveryToken);
    const expiresAt = new Date(
      now.getTime() + ACCOUNT_DELETION_RECOVERY_TTL_MS,
    );

    await this.prisma.$transaction(async (tx: TransactionPrisma) => {
      const user = (await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, role: true, firebaseUid: true },
      })) as DeletionTargetUser | null;

      if (!user) {
        throw new NotFoundException('Account not found.');
      }

      await this.assertAdminDeletionAllowed(tx, user.id, user.role, now);

      const existing = (await tx.accountDeletionRecovery.findUnique({
        where: { userId: user.id },
        select: { status: true, lockUntil: true },
      })) as {
        status: AccountDeletionRecoveryStatus;
        lockUntil: Date;
      } | null;

      if (
        existing &&
        existing.status !== 'COMPLETED' &&
        existing.lockUntil > now
      ) {
        throw new ConflictException('Account deletion is already in progress.');
      }

      const nextStatus: AccountDeletionRecoveryStatus =
        existing?.status === 'FIREBASE_DELETED'
          ? 'FIREBASE_DELETED'
          : 'STARTED';

      await tx.accountDeletionRecovery.upsert({
        where: { userId: user.id },
        create: {
          tokenHash,
          userId: user.id,
          firebaseUid: user.firebaseUid,
          email: user.email,
          userRole: user.role,
          status: nextStatus,
          expiresAt,
          lockUntil: new Date(0),
          lastError: null,
          completedAt: null,
        },
        update: {
          tokenHash,
          firebaseUid: user.firebaseUid,
          email: user.email,
          userRole: user.role,
          status: nextStatus,
          expiresAt,
          lockUntil: new Date(0),
          lastError: null,
          completedAt: null,
        },
      });
    });

    return { recoveryToken, expiresAt };
  }

  async deleteAccount(
    userId: string,
    confirmed: boolean,
    preparedRecoveryToken?: string,
    now = new Date(),
  ): Promise<AccountDeletionCompletionResult> {
    if (confirmed !== true) {
      throw new BadRequestException(
        'You must explicitly confirm permanent account deletion.',
      );
    }

    if (this.deletingUserIds.has(userId)) {
      throw new ConflictException('Account deletion is already in progress.');
    }

    this.deletingUserIds.add(userId);
    try {
      const claimLockUntil = new Date(now.getTime() + ACCOUNT_DELETION_LOCK_MS);
      const preparedToken = preparedRecoveryToken?.trim();
      const preparedHash =
        preparedToken && preparedToken.length >= 32
          ? hashRecoveryToken(preparedToken)
          : undefined;
      let ephemeralToken: string | undefined;

      const record = (await this.prisma.$transaction(
        async (tx: TransactionPrisma) => {
          const user = (await tx.user.findUnique({
            where: { id: userId },
            select: { id: true, email: true, role: true, firebaseUid: true },
          })) as DeletionTargetUser | null;

          if (!user) {
            throw new NotFoundException('Account not found.');
          }

          await this.assertAdminDeletionAllowed(tx, user.id, user.role, now);

          const existing = (await tx.accountDeletionRecovery.findUnique({
            where: { userId: user.id },
            select: {
              id: true,
              tokenHash: true,
              status: true,
              expiresAt: true,
              lockUntil: true,
            },
          })) as {
            id: string;
            tokenHash: string;
            status: AccountDeletionRecoveryStatus;
            expiresAt: Date;
            lockUntil: Date;
          } | null;

          if (
            existing &&
            existing.status !== 'COMPLETED' &&
            existing.lockUntil > now
          ) {
            throw new ConflictException(
              'Account deletion is already in progress.',
            );
          }

          const matchingPrepared =
            existing &&
            preparedHash &&
            existing.tokenHash === preparedHash &&
            existing.status !== 'COMPLETED' &&
            existing.expiresAt > now;

          let nextTokenHash: string;
          let nextExpiresAt: Date;
          if (matchingPrepared) {
            nextTokenHash = existing.tokenHash;
            nextExpiresAt = existing.expiresAt;
          } else {
            ephemeralToken = randomBytes(32).toString('base64url');
            nextTokenHash = hashRecoveryToken(ephemeralToken);
            nextExpiresAt = new Date(
              now.getTime() + ACCOUNT_DELETION_RECOVERY_TTL_MS,
            );
          }

          const nextStatus: AccountDeletionRecoveryStatus =
            existing?.status === 'FIREBASE_DELETED'
              ? 'FIREBASE_DELETED'
              : 'STARTED';

          return (await tx.accountDeletionRecovery.upsert({
            where: { userId: user.id },
            create: {
              tokenHash: nextTokenHash,
              userId: user.id,
              firebaseUid: user.firebaseUid,
              email: user.email,
              userRole: user.role,
              status: nextStatus,
              expiresAt: nextExpiresAt,
              lockUntil: claimLockUntil,
              lastError: null,
              completedAt: null,
            },
            update: {
              tokenHash: nextTokenHash,
              firebaseUid: user.firebaseUid,
              email: user.email,
              userRole: user.role,
              status: nextStatus,
              expiresAt: nextExpiresAt,
              lockUntil: claimLockUntil,
              lastError: null,
              completedAt: null,
            },
            select: {
              id: true,
              userId: true,
              firebaseUid: true,
              email: true,
              userRole: true,
              status: true,
              expiresAt: true,
              lockUntil: true,
            },
          })) as AccountDeletionRecoveryRecord;
        },
      )) as AccountDeletionRecoveryRecord;

      return await this.executeDeletionWithRecovery(
        record,
        claimLockUntil,
        now,
        ephemeralToken,
      );
    } finally {
      this.deletingUserIds.delete(userId);
    }
  }

  async recoverAccountDeletion(
    recoveryToken: string,
    now = new Date(),
  ): Promise<AccountDeletionCompletionResult> {
    const trimmed =
      typeof recoveryToken === 'string' ? recoveryToken.trim() : '';
    if (trimmed.length < 32) {
      throw new UnauthorizedException(
        'Invalid or expired deletion recovery token.',
      );
    }

    const tokenHash = hashRecoveryToken(trimmed);
    const claimLockUntil = new Date(now.getTime() + ACCOUNT_DELETION_LOCK_MS);
    const claimed = await this.prisma.accountDeletionRecovery.updateMany({
      where: {
        tokenHash,
        status: { in: ['STARTED', 'FIREBASE_DELETED'] },
        expiresAt: { gt: now },
        lockUntil: { lte: now },
      },
      data: {
        lockUntil: claimLockUntil,
        lastError: null,
      },
    });

    if (claimed.count !== 1) {
      const existing = (await this.prisma.accountDeletionRecovery.findUnique({
        where: { tokenHash },
        select: { status: true, expiresAt: true, lockUntil: true },
      })) as {
        status: AccountDeletionRecoveryStatus;
        expiresAt: Date;
        lockUntil: Date;
      } | null;

      if (
        existing &&
        existing.status !== 'COMPLETED' &&
        existing.expiresAt > now &&
        existing.lockUntil > now
      ) {
        throw new ConflictException(
          'Account deletion recovery is already in progress. Please wait a moment and retry.',
        );
      }

      if (
        existing &&
        existing.status === 'COMPLETED' &&
        existing.expiresAt > now
      ) {
        return {
          deleted: true,
          alreadyCompleted: true,
          message: 'Your account has already been permanently deleted.',
        };
      }

      throw new UnauthorizedException(
        'Invalid or expired deletion recovery token.',
      );
    }

    const record = (await this.prisma.accountDeletionRecovery.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        firebaseUid: true,
        email: true,
        userRole: true,
        status: true,
        expiresAt: true,
        lockUntil: true,
      },
    })) as AccountDeletionRecoveryRecord | null;

    if (!record || record.status === 'COMPLETED') {
      throw new UnauthorizedException(
        'Invalid or expired deletion recovery token.',
      );
    }

    if (this.deletingUserIds.has(record.userId)) {
      await this.releaseDeletionRecoveryLock(record.id, claimLockUntil);
      throw new ConflictException(
        'Account deletion recovery is already in progress. Please wait a moment and retry.',
      );
    }

    this.deletingUserIds.add(record.userId);
    try {
      return await this.executeDeletionWithRecovery(
        record,
        claimLockUntil,
        now,
      );
    } finally {
      this.deletingUserIds.delete(record.userId);
    }
  }

  async completeOperationalAccountDeletionRecovery(
    recoveryId: string,
    now = new Date(),
  ): Promise<AccountDeletionCompletionResult> {
    const normalizedId = recoveryId?.trim();
    if (!normalizedId) {
      throw new BadRequestException('Recovery ID is required.');
    }

    const claimLockUntil = new Date(now.getTime() + ACCOUNT_DELETION_LOCK_MS);
    const claimed = await this.prisma.accountDeletionRecovery.updateMany({
      where: {
        id: normalizedId,
        status: 'FIREBASE_DELETED',
        lockUntil: { lte: now },
      },
      data: {
        lockUntil: claimLockUntil,
        lastError: null,
      },
    });

    if (claimed.count !== 1) {
      const existing = (await this.prisma.accountDeletionRecovery.findUnique({
        where: { id: normalizedId },
        select: { status: true, lockUntil: true },
      })) as {
        status: AccountDeletionRecoveryStatus;
        lockUntil: Date;
      } | null;

      if (!existing) {
        throw new NotFoundException(
          'Account deletion recovery record not found.',
        );
      }

      if (existing.status === 'COMPLETED') {
        return {
          deleted: true,
          alreadyCompleted: true,
          message: 'Account deletion recovery record is already completed.',
        };
      }

      if (existing.status === 'STARTED') {
        throw new ConflictException(
          'Operational recovery only applies to records whose Firebase identity has already been deleted.',
        );
      }

      throw new ConflictException(
        'Account deletion recovery is currently locked by an active worker.',
      );
    }

    const record = (await this.prisma.accountDeletionRecovery.findUnique({
      where: { id: normalizedId },
      select: {
        id: true,
        userId: true,
        firebaseUid: true,
        email: true,
        userRole: true,
        status: true,
        expiresAt: true,
        lockUntil: true,
      },
    })) as AccountDeletionRecoveryRecord | null;

    if (!record) {
      throw new NotFoundException(
        'Account deletion recovery record not found.',
      );
    }

    if (this.deletingUserIds.has(record.userId)) {
      await this.releaseDeletionRecoveryLock(record.id, claimLockUntil);
      throw new ConflictException(
        'Account deletion recovery is already in progress. Please wait a moment and retry.',
      );
    }

    this.deletingUserIds.add(record.userId);
    try {
      return await this.executeDeletionWithRecovery(
        record,
        claimLockUntil,
        now,
      );
    } finally {
      this.deletingUserIds.delete(record.userId);
    }
  }

  private async releaseDeletionRecoveryLock(
    recoveryId: string,
    claimLockUntil: Date,
    lastError?: string,
  ): Promise<void> {
    await this.prisma.accountDeletionRecovery.updateMany({
      where: {
        id: recoveryId,
        lockUntil: claimLockUntil,
      },
      data: {
        lockUntil: new Date(0),
        ...(lastError !== undefined ? { lastError } : {}),
      },
    });
  }

  private async executeDeletionWithRecovery(
    record: AccountDeletionRecoveryRecord,
    claimLockUntil: Date,
    now: Date,
    ephemeralRecoveryToken?: string,
  ): Promise<AccountDeletionCompletionResult> {
    let firebaseDeleted = record.status === 'FIREBASE_DELETED';

    try {
      const targetCheck = (await this.prisma.$transaction(
        async (tx: TransactionPrisma) => {
          const user = (await tx.user.findUnique({
            where: { id: record.userId },
            select: { id: true, email: true, role: true, firebaseUid: true },
          })) as DeletionTargetUser | null;

          if (!user) {
            return null;
          }

          if (
            user.firebaseUid !== record.firebaseUid ||
            normalizeIdentityEmail(user.email) !==
              normalizeIdentityEmail(record.email)
          ) {
            throw new ConflictException(
              'Account identity does not match the deletion recovery record.',
            );
          }

          if (!firebaseDeleted) {
            await this.assertAdminDeletionAllowed(tx, user.id, user.role, now);
          }

          return user;
        },
      )) as DeletionTargetUser | null;

      if (!firebaseDeleted && record.firebaseUid) {
        if (targetCheck) {
          await this.firebaseAdmin.deleteUserIfExists(
            record.firebaseUid,
            record.email,
          );
        } else {
          await this.firebaseAdmin.deleteUserIfExists(
            record.firebaseUid,
            record.email,
          );
        }
        firebaseDeleted = true;
        await this.prisma.accountDeletionRecovery.updateMany({
          where: {
            id: record.id,
            lockUntil: claimLockUntil,
          },
          data: {
            status: 'FIREBASE_DELETED',
          },
        });
      }

      await this.prisma.$transaction(async (tx: TransactionPrisma) => {
        const current = (await tx.user.findUnique({
          where: { id: record.userId },
          select: { id: true, email: true, role: true, firebaseUid: true },
        })) as DeletionTargetUser | null;

        if (current) {
          if (
            current.firebaseUid !== record.firebaseUid ||
            normalizeIdentityEmail(current.email) !==
              normalizeIdentityEmail(record.email)
          ) {
            throw new ConflictException(
              'Account identity does not match the deletion recovery record.',
            );
          }

          if (!firebaseDeleted) {
            await this.assertAdminDeletionAllowed(
              tx,
              current.id,
              current.role,
              now,
            );
          }

          await tx.user.delete({ where: { id: current.id } });
        }

        const finalized = await tx.accountDeletionRecovery.updateMany({
          where: {
            id: record.id,
            lockUntil: claimLockUntil,
          },
          data: {
            status: 'COMPLETED',
            completedAt: now,
            lockUntil: new Date(0),
            lastError: null,
            email: null,
            firebaseUid: null,
          },
        });

        if (finalized.count !== 1) {
          throw new ConflictException(
            'Account deletion recovery lock expired. Please retry.',
          );
        }
      });

      return {
        deleted: true,
        message: 'Your account has been permanently deleted.',
      };
    } catch (error) {
      const safeMessage = formatSafeDeletionError(error);
      try {
        await this.releaseDeletionRecoveryLock(
          record.id,
          claimLockUntil,
          safeMessage,
        );
      } catch (releaseError) {
        this.logger.warn(
          `Failed releasing recovery lock for recovery ${record.id}: ${formatSafeDeletionError(releaseError)}`,
        );
      }

      if (error instanceof ConflictException) {
        throw error;
      }

      this.logger.warn(
        `Account deletion did not complete for recovery ${record.id}: ${safeMessage}`,
      );

      const userFacingMessage = firebaseDeleted
        ? 'Your sign-in credentials were removed, but we could not finish deleting your account data. Retry now to complete deletion.'
        : 'We could not delete your account. Please retry to complete deletion.';

      if (ephemeralRecoveryToken) {
        throw new ServiceUnavailableException({
          statusCode: 503,
          message: userFacingMessage,
          recoverable: true,
          recoveryToken: ephemeralRecoveryToken,
          expiresAt: record.expiresAt.toISOString(),
        });
      }

      throw new ServiceUnavailableException(userFacingMessage);
    }
  }

  async forgotPassword({ email }: ForgotPasswordDto) {
    this.assertPasswordRecoveryEnabled();

    const user = await this.prisma.user.findUnique({
      where: { email: email.trim().toLowerCase() },
    });

    if (user?.email && user.password) {
      const token = randomBytes(32).toString('hex');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      await this.prisma.passwordResetToken.deleteMany({
        where: { userId: user.id },
      });
      await this.prisma.passwordResetToken.create({
        data: {
          tokenHash,
          userId: user.id,
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        },
      });
      const sent = await this.emailService.sendPasswordResetEmail(
        user.email,
        token,
      );
      if (!sent) {
        this.logger.warn('Password reset email could not be delivered.');
      }
    }

    return {
      message:
        'If an account exists for that email, and email delivery is available, reset instructions will arrive shortly.',
    };
  }

  async resetPassword({ token, password }: ResetPasswordDto) {
    this.assertPasswordRecoveryEnabled();

    const tokenHash = createHash('sha256').update(token).digest('hex');
    const resetToken = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
    });
    if (!resetToken || resetToken.expiresAt <= new Date()) {
      throw new UnauthorizedException(
        'This password reset link is invalid or expired.',
      );
    }

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: resetToken.userId },
        data: {
          password: await bcrypt.hash(password, 12),
          tokenVersion: { increment: 1 },
        },
      }),
      this.prisma.passwordResetToken.delete({
        where: { id: resetToken.id },
      }),
      this.prisma.passwordResetToken.deleteMany({
        where: { userId: resetToken.userId },
      }),
    ]);

    return { message: 'Your password has been reset. You can now sign in.' };
  }

  private assertPasswordRecoveryEnabled() {
    if (process.env.PASSWORD_RESET_ENABLED !== 'true') {
      throw new ServiceUnavailableException(
        'Password recovery is temporarily unavailable. Please try again later.',
      );
    }
  }
}
