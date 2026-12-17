import * as bcrypt from 'bcryptjs';
jest.mock('@nestjs/jwt', () => ({
  JwtService: class JwtService {},
}));

import { JwtService } from '@nestjs/jwt';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from './email.service';
import { AuthService } from './auth.service';
import { FirebaseAdminService } from './firebase-admin.service';

describe('AuthService', () => {
  const prisma = {
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
      delete: jest.fn(),
    },
    passwordResetToken: {
      findUnique: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
    },
    accountDeletionRecovery: {
      findUnique: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
      upsert: jest.fn(),
    },
    acquireAdvisoryXactLock: jest.fn(),
    $transaction: jest.fn(),
  };
  const jwtService = { signAsync: jest.fn() };
  const emailService = { sendPasswordResetEmail: jest.fn() };
  const firebaseAdmin = {
    createLegacyMigrationToken: jest.fn(),
    verifyIdToken: jest.fn(),
    deleteUserIfExists: jest.fn(),
  };
  let service: AuthService;
  const originalPasswordResetEnabled = process.env.PASSWORD_RESET_ENABLED;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.PASSWORD_RESET_ENABLED = 'true';
    service = new AuthService(
      prisma as unknown as PrismaService,
      jwtService as unknown as JwtService,
      emailService as unknown as EmailService,
      firebaseAdmin as unknown as FirebaseAdminService,
    );
    emailService.sendPasswordResetEmail.mockResolvedValue(true);
    firebaseAdmin.createLegacyMigrationToken.mockResolvedValue({
      uid: 'firebase-user-1',
      customToken: 'firebase-custom-token',
    });
    prisma.$transaction.mockImplementation((arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (tx: typeof prisma) => Promise<unknown>)(prisma)
        : Promise.resolve([]),
    );
    prisma.user.update.mockResolvedValue({});
    prisma.user.delete.mockResolvedValue({});
    prisma.user.count.mockResolvedValue(2);
    prisma.accountDeletionRecovery.findUnique.mockResolvedValue(null);
    prisma.accountDeletionRecovery.count.mockResolvedValue(0);
    prisma.accountDeletionRecovery.updateMany.mockResolvedValue({ count: 1 });
    prisma.acquireAdvisoryXactLock.mockResolvedValue(undefined);
    prisma.accountDeletionRecovery.upsert.mockImplementation(
      (args: {
        create: {
          userId: string;
          firebaseUid: string | null;
          email: string | null;
          userRole?: string;
          status: string;
          expiresAt: Date;
          lockUntil: Date;
        };
      }) =>
        Promise.resolve({
          id: 'rec-default',
          userId: args.create.userId,
          firebaseUid: args.create.firebaseUid,
          email: args.create.email,
          userRole: args.create.userRole ?? 'USER',
          status: args.create.status,
          expiresAt: args.create.expiresAt,
          lockUntil: args.create.lockUntil,
        }),
    );
    firebaseAdmin.deleteUserIfExists.mockResolvedValue('deleted');
    prisma.passwordResetToken.delete.mockResolvedValue({});
    prisma.passwordResetToken.deleteMany.mockResolvedValue({ count: 0 });
  });

  afterAll(() => {
    if (originalPasswordResetEnabled === undefined) {
      delete process.env.PASSWORD_RESET_ENABLED;
    } else {
      process.env.PASSWORD_RESET_ENABLED = originalPasswordResetEnabled;
    }
  });

  it('migrates valid legacy credentials into Firebase', async () => {
    const password = await bcrypt.hash('strong-password', 4);
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      name: 'Member',
      email: 'member@example.com',
      role: 'ADMIN',
      password,
      tokenVersion: 3,
    });
    const result = await service.login({
      email: 'MEMBER@example.com',
      password: 'strong-password',
    });

    expect(firebaseAdmin.createLegacyMigrationToken).toHaveBeenCalledWith({
      uid: 'user-1',
      email: 'member@example.com',
      password: 'strong-password',
      displayName: 'Member',
    });
    expect(result).toEqual({
      customToken: 'firebase-custom-token',
    });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { firebaseUid: 'firebase-user-1' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('creates a SWEPack user for a verified Firebase account', async () => {
    firebaseAdmin.verifyIdToken.mockResolvedValue({
      uid: 'firebase-user-1',
      email: 'member@example.com',
      email_verified: true,
      name: 'Member',
    });
    prisma.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    prisma.user.create.mockResolvedValue({
      id: 'user-1',
      name: 'Member',
      email: 'member@example.com',
      firebaseUid: 'firebase-user-1',
      role: 'USER',
      tokenVersion: 0,
    });
    jwtService.signAsync.mockResolvedValue('jwt-token');

    await expect(
      service.exchangeFirebaseToken('firebase-id-token'),
    ).resolves.toEqual({
      accessToken: 'jwt-token',
      user: {
        id: 'user-1',
        name: 'Member',
        email: 'member@example.com',
        role: 'USER',
        githubConnected: false,
      },
    });
    expect(firebaseAdmin.verifyIdToken).toHaveBeenCalledWith(
      'firebase-id-token',
    );
    expect(prisma.user.create).toHaveBeenCalledWith({
      data: {
        name: 'Member',
        email: 'member@example.com',
        firebaseUid: 'firebase-user-1',
      },
    });
  });

  it('links a verified Firebase account to an existing SWEPack user', async () => {
    firebaseAdmin.verifyIdToken.mockResolvedValue({
      uid: 'firebase-user-1',
      email: 'member@example.com',
      email_verified: true,
    });
    prisma.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'user-1',
      name: 'Member',
      email: 'member@example.com',
      password: 'legacy-hash',
      firebaseUid: null,
      role: 'ADMIN',
      tokenVersion: 0,
    });
    prisma.user.update.mockResolvedValue({
      id: 'user-1',
      name: 'Member',
      email: 'member@example.com',
      password: 'legacy-hash',
      firebaseUid: 'firebase-user-1',
      role: 'ADMIN',
      tokenVersion: 1,
    });
    jwtService.signAsync.mockResolvedValue('jwt-token');

    await service.exchangeFirebaseToken('firebase-id-token');

    expect(prisma.user.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'user-1' },
      data: { firebaseUid: 'firebase-user-1', tokenVersion: { increment: 1 } },
    });
    expect(prisma.user.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'user-1' },
      data: { password: null, tokenVersion: { increment: 1 } },
    });
    expect(prisma.passwordResetToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
    });
    expect(jwtService.signAsync).toHaveBeenCalledWith({
      sub: 'user-1',
      email: 'member@example.com',
      role: 'ADMIN',
      name: 'Member',
      tokenVersion: 2,
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('does not create a SWEPack user for an unverified Firebase email', async () => {
    firebaseAdmin.verifyIdToken.mockResolvedValue({
      uid: 'firebase-user-1',
      email: 'member@example.com',
      email_verified: false,
    });
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.exchangeFirebaseToken('firebase-id-token'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('does not accept a password for a passwordless GitHub account', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'github-user',
      name: 'GitHub member',
      email: null,
      role: 'USER',
      password: null,
      tokenVersion: 0,
    });

    await expect(
      service.login({ email: 'member@example.com', password: 'password' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(jwtService.signAsync).not.toHaveBeenCalled();
  });

  it('revokes existing sessions on logout', async () => {
    await expect(service.logout('user-1')).resolves.toEqual({
      message: 'You have been signed out.',
    });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { tokenVersion: { increment: 1 } },
    });
  });

  it('requires explicit confirmation before deleting or preparing deletion recovery', async () => {
    await expect(
      service.prepareAccountDeletionRecovery('user-1', false),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.deleteAccount('user-1', false)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    prisma.user.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.deleteAccount('user-missing', true),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(firebaseAdmin.deleteUserIfExists).not.toHaveBeenCalled();
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it('immediately deletes Firebase user and PostgreSQL user and marks recovery COMPLETED without returning a token', async () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'user-1@example.com',
        role: 'USER',
        firebaseUid: 'fb-uid-1',
      })
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'user-1@example.com',
        role: 'USER',
        firebaseUid: 'fb-uid-1',
      })
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'user-1@example.com',
        role: 'USER',
        firebaseUid: 'fb-uid-1',
      });

    const result = await service.deleteAccount('user-1', true, undefined, now);
    expect(result).toEqual({
      deleted: true,
      message: 'Your account has been permanently deleted.',
    });
    expect(result).not.toHaveProperty('recoveryToken');
    expect(firebaseAdmin.deleteUserIfExists).toHaveBeenCalledWith(
      'fb-uid-1',
      'user-1@example.com',
    );
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-1' },
    });
    expect(prisma.accountDeletionRecovery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'FIREBASE_DELETED' },
      }),
    );
    expect(prisma.accountDeletionRecovery.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: {
          status: 'COMPLETED',
          completedAt: now,
          lockUntil: new Date(0),
          lastError: null,
          email: null,
          firebaseUid: null,
        },
      }),
    );
  });

  it('handles missing Firebase identity safely (auth/user-not-found or unlinked) and completes PostgreSQL deletion', async () => {
    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-missing-fb',
        email: 'missing-fb@example.com',
        role: 'USER',
        firebaseUid: 'fb-missing',
      })
      .mockResolvedValueOnce({
        id: 'user-missing-fb',
        email: 'missing-fb@example.com',
        role: 'USER',
        firebaseUid: 'fb-missing',
      })
      .mockResolvedValueOnce({
        id: 'user-missing-fb',
        email: 'missing-fb@example.com',
        role: 'USER',
        firebaseUid: 'fb-missing',
      });
    firebaseAdmin.deleteUserIfExists.mockResolvedValueOnce('not_found');

    await expect(
      service.deleteAccount('user-missing-fb', true),
    ).resolves.toEqual({
      deleted: true,
      message: 'Your account has been permanently deleted.',
    });
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-missing-fb' },
    });

    prisma.user.delete.mockClear();
    firebaseAdmin.deleteUserIfExists.mockClear();

    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-github-only',
        email: null,
        role: 'USER',
        firebaseUid: null,
      })
      .mockResolvedValueOnce({
        id: 'user-github-only',
        email: null,
        role: 'USER',
        firebaseUid: null,
      })
      .mockResolvedValueOnce({
        id: 'user-github-only',
        email: null,
        role: 'USER',
        firebaseUid: null,
      });

    await expect(
      service.deleteAccount('user-github-only', true),
    ).resolves.toEqual({
      deleted: true,
      message: 'Your account has been permanently deleted.',
    });
    expect(firebaseAdmin.deleteUserIfExists).not.toHaveBeenCalled();
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-github-only' },
    });
  });

  it('prevents deletion of the sole remaining administrator account during intent preparation and execution', async () => {
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'admin-1',
      email: 'admin@example.com',
      role: 'ADMIN',
      firebaseUid: 'fb-admin-1',
    });
    prisma.user.count.mockResolvedValueOnce(1);

    await expect(
      service.prepareAccountDeletionRecovery('admin-1', true),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.accountDeletionRecovery.upsert).not.toHaveBeenCalled();

    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'admin-1',
      email: 'admin@example.com',
      role: 'ADMIN',
      firebaseUid: 'fb-admin-1',
    });
    prisma.user.count.mockResolvedValueOnce(1);

    await expect(service.deleteAccount('admin-1', true)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.acquireAdvisoryXactLock).toHaveBeenCalledWith(739104218);
    expect(firebaseAdmin.deleteUserIfExists).not.toHaveBeenCalled();
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it('preserves recovery state when Firebase deletion fails and supports token recovery without user auth after partial PostgreSQL failure', async () => {
    const startNow = new Date('2026-12-11T12:00:00.000Z');
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'user-fb-fail',
      email: 'fbfail@example.com',
      role: 'USER',
      firebaseUid: 'fb-fail',
    });

    const prepared = await service.prepareAccountDeletionRecovery(
      'user-fb-fail',
      true,
      startNow,
    );
    expect(prepared.recoveryToken.length).toBeGreaterThanOrEqual(32);

    // Firebase fails during DELETE: DB user untouched, lock released
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce({
      id: 'rec-fb-fail',
      userId: 'user-fb-fail',
      firebaseUid: 'fb-fail',
      email: 'fbfail@example.com',
      status: 'STARTED',
      expiresAt: prepared.expiresAt,
      lockUntil: new Date(0),
    });
    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-fb-fail',
        email: 'fbfail@example.com',
        role: 'USER',
        firebaseUid: 'fb-fail',
      })
      .mockResolvedValueOnce({
        id: 'user-fb-fail',
        email: 'fbfail@example.com',
        role: 'USER',
        firebaseUid: 'fb-fail',
      });
    firebaseAdmin.deleteUserIfExists.mockRejectedValueOnce(
      new ServiceUnavailableException(
        'Firebase could not delete the authentication user. Please retry.',
      ),
    );

    await expect(
      service.deleteAccount(
        'user-fb-fail',
        true,
        prepared.recoveryToken,
        startNow,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.user.delete).not.toHaveBeenCalled();

    // Connection drop / browser closed after Firebase deleted but PostgreSQL failed:
    // Resuming later via recoverAccountDeletion (NO JWT session required) deletes PostgreSQL user cleanly
    const recoverNow = new Date('2026-12-11T12:10:00.000Z');
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce({
      id: 'rec-partial',
      userId: 'user-partial',
      firebaseUid: 'fb-partial',
      email: 'partial@example.com',
      status: 'FIREBASE_DELETED',
      expiresAt: new Date('2026-12-12T12:00:00.000Z'),
      lockUntil: new Date(recoverNow.getTime() + 120_000),
    });
    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-partial',
        email: 'partial@example.com',
        role: 'USER',
        firebaseUid: 'fb-partial',
      })
      .mockResolvedValueOnce({
        id: 'user-partial',
        email: 'partial@example.com',
        role: 'USER',
        firebaseUid: 'fb-partial',
      });
    prisma.user.delete.mockRejectedValueOnce(
      new Error(
        'postgresql://admin:topsecret@db.prisma.io:5432/app timeout for partial@example.com Bearer tok123',
      ),
    );

    let thrownMessage = '';
    try {
      await service.recoverAccountDeletion(prepared.recoveryToken, recoverNow);
    } catch (error) {
      thrownMessage = error instanceof Error ? error.message : '';
    }
    expect(thrownMessage).toContain('Your sign-in credentials were removed');
    expect(thrownMessage).not.toContain('partial@example.com');
    expect(thrownMessage).not.toContain('postgresql://');
    expect(prisma.accountDeletionRecovery.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: {
          lockUntil: new Date(0),
          lastError:
            '[REDACTED_URL] timeout for [REDACTED_EMAIL] Bearer [REDACTED]',
        },
      }),
    );

    // Retry via recovery token alone (still no Firebase call needed because status === FIREBASE_DELETED)
    firebaseAdmin.deleteUserIfExists.mockClear();
    const retryNow = new Date('2026-12-11T12:12:00.000Z');
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce({
      id: 'rec-partial',
      userId: 'user-partial',
      firebaseUid: 'fb-partial',
      email: 'partial@example.com',
      status: 'FIREBASE_DELETED',
      expiresAt: new Date('2026-12-12T12:00:00.000Z'),
      lockUntil: new Date(retryNow.getTime() + 120_000),
    });
    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-partial',
        email: 'partial@example.com',
        role: 'USER',
        firebaseUid: 'fb-partial',
      })
      .mockResolvedValueOnce({
        id: 'user-partial',
        email: 'partial@example.com',
        role: 'USER',
        firebaseUid: 'fb-partial',
      });
    prisma.user.delete.mockResolvedValueOnce({ id: 'user-partial' });

    await expect(
      service.recoverAccountDeletion(prepared.recoveryToken, retryNow),
    ).resolves.toEqual({
      deleted: true,
      message: 'Your account has been permanently deleted.',
    });
    expect(firebaseAdmin.deleteUserIfExists).not.toHaveBeenCalled();
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-partial' },
    });
    expect(prisma.accountDeletionRecovery.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: {
          status: 'COMPLETED',
          completedAt: retryNow,
          lockUntil: new Date(0),
          lastError: null,
          email: null,
          firebaseUid: null,
        },
      }),
    );
  });

  it('ignores another user’s recovery token in deleteAccount and deletes only the authenticated user', async () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    const userAToken = 'user-a-prepared-recovery-token-0123456789abcd';

    // Case 1: User B has no recovery record and presents User A's token
    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-b',
        email: 'user-b@example.com',
        role: 'USER',
        firebaseUid: 'fb-uid-b',
      })
      .mockResolvedValueOnce({
        id: 'user-b',
        email: 'user-b@example.com',
        role: 'USER',
        firebaseUid: 'fb-uid-b',
      })
      .mockResolvedValueOnce({
        id: 'user-b',
        email: 'user-b@example.com',
        role: 'USER',
        firebaseUid: 'fb-uid-b',
      });
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce(null);
    prisma.user.delete.mockResolvedValueOnce({ id: 'user-b' });

    await expect(
      service.deleteAccount('user-b', true, userAToken, now),
    ).resolves.toEqual({
      deleted: true,
      message: 'Your account has been permanently deleted.',
    });

    expect(prisma.accountDeletionRecovery.findUnique).toHaveBeenCalledWith({
      where: { userId: 'user-b' },
      select: expect.any(Object),
    });
    expect(prisma.accountDeletionRecovery.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-b' },
        create: expect.objectContaining({
          userId: 'user-b',
          status: 'STARTED',
        }),
      }),
    );
    expect(firebaseAdmin.deleteUserIfExists).toHaveBeenCalledWith(
      'fb-uid-b',
      'user-b@example.com',
    );
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-b' },
    });
    expect(prisma.user.delete).not.toHaveBeenCalledWith({
      where: { id: 'user-a' },
    });

    // Case 2: User B has an existing recovery record and presents User A's token
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (tx: typeof prisma) => Promise<unknown>)(prisma)
        : Promise.resolve([]),
    );
    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-b',
        email: 'user-b@example.com',
        role: 'USER',
        firebaseUid: 'fb-uid-b',
      })
      .mockResolvedValueOnce({
        id: 'user-b',
        email: 'user-b@example.com',
        role: 'USER',
        firebaseUid: 'fb-uid-b',
      })
      .mockResolvedValueOnce({
        id: 'user-b',
        email: 'user-b@example.com',
        role: 'USER',
        firebaseUid: 'fb-uid-b',
      });
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce({
      id: 'rec-user-b',
      tokenHash: 'different-user-b-token-hash',
      status: 'STARTED',
      expiresAt: new Date('2026-12-12T12:00:00.000Z'),
      lockUntil: new Date(0),
    });
    prisma.accountDeletionRecovery.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.delete.mockResolvedValueOnce({ id: 'user-b' });

    await expect(
      service.deleteAccount('user-b', true, userAToken, now),
    ).resolves.toEqual({
      deleted: true,
      message: 'Your account has been permanently deleted.',
    });

    const upsertCall = prisma.accountDeletionRecovery.upsert.mock.calls[0][0];
    expect(upsertCall.where).toEqual({ userId: 'user-b' });
    expect(upsertCall.update.tokenHash).not.toBe('different-user-b-token-hash');
    expect(firebaseAdmin.deleteUserIfExists).toHaveBeenCalledWith(
      'fb-uid-b',
      'user-b@example.com',
    );
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-b' },
    });
  });

  it('rejects invalid, expired, reused, and concurrently locked recovery tokens safely', async () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    const token = 'valid-high-entropy-recovery-token-0123456789';

    // Short / invalid token
    await expect(
      service.recoverAccountDeletion('too-short', now),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Unknown token
    prisma.accountDeletionRecovery.updateMany.mockResolvedValueOnce({
      count: 0,
    });
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.recoverAccountDeletion(token, now),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Expired token
    prisma.accountDeletionRecovery.updateMany.mockResolvedValueOnce({
      count: 0,
    });
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce({
      status: 'FIREBASE_DELETED',
      expiresAt: new Date('2026-12-11T11:59:59.000Z'),
      lockUntil: new Date(0),
    });
    await expect(
      service.recoverAccountDeletion(token, now),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Completed token within expiry window acknowledges completion idempotently (repeated acks do not re-run deletion)
    prisma.accountDeletionRecovery.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 0 });
    prisma.accountDeletionRecovery.findUnique
      .mockResolvedValueOnce({
        status: 'COMPLETED',
        expiresAt: new Date('2026-12-12T12:00:00.000Z'),
        lockUntil: new Date(0),
      })
      .mockResolvedValueOnce({
        status: 'COMPLETED',
        expiresAt: new Date('2026-12-12T12:00:00.000Z'),
        lockUntil: new Date(0),
      });
    await expect(service.recoverAccountDeletion(token, now)).resolves.toEqual({
      deleted: true,
      alreadyCompleted: true,
      message: 'Your account has already been permanently deleted.',
    });
    await expect(service.recoverAccountDeletion(token, now)).resolves.toEqual({
      deleted: true,
      alreadyCompleted: true,
      message: 'Your account has already been permanently deleted.',
    });
    expect(firebaseAdmin.deleteUserIfExists).not.toHaveBeenCalled();
    expect(prisma.user.delete).not.toHaveBeenCalled();

    // Expired COMPLETED token is rejected
    prisma.accountDeletionRecovery.updateMany.mockResolvedValueOnce({
      count: 0,
    });
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce({
      status: 'COMPLETED',
      expiresAt: new Date('2026-12-11T11:59:59.000Z'),
      lockUntil: new Date(0),
    });
    await expect(
      service.recoverAccountDeletion(token, now),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Concurrent locked recovery attempt
    prisma.accountDeletionRecovery.updateMany.mockResolvedValueOnce({
      count: 0,
    });
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce({
      status: 'FIREBASE_DELETED',
      expiresAt: new Date('2026-12-12T12:00:00.000Z'),
      lockUntil: new Date(now.getTime() + 60_000),
    });
    await expect(
      service.recoverAccountDeletion(token, now),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(firebaseAdmin.deleteUserIfExists).not.toHaveBeenCalled();
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it('completes expired incomplete FIREBASE_DELETED recovery operations via operational process after cookie or token loss', async () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    const token = 'expired-recovery-token-with-orphan-user-0123456';

    // Public browser recovery rejects expired FIREBASE_DELETED token
    prisma.accountDeletionRecovery.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    prisma.accountDeletionRecovery.findUnique
      .mockResolvedValueOnce({
        status: 'FIREBASE_DELETED',
        expiresAt: new Date('2026-12-11T11:00:00.000Z'),
        lockUntil: new Date(0),
      })
      .mockResolvedValueOnce({
        id: 'rec-expired-partial',
        userId: 'user-orphan',
        firebaseUid: 'fb-orphan',
        email: 'orphan@example.com',
        userRole: 'ADMIN',
        status: 'FIREBASE_DELETED',
        expiresAt: new Date('2026-12-11T11:00:00.000Z'),
        lockUntil: new Date(now.getTime() + 120_000),
      });
    await expect(
      service.recoverAccountDeletion(token, now),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Operator recovery completes the orphaned PostgreSQL user cleanup cleanly
    prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-orphan',
        email: 'orphan@example.com',
        role: 'ADMIN',
        firebaseUid: 'fb-orphan',
      })
      .mockResolvedValueOnce({
        id: 'user-orphan',
        email: 'orphan@example.com',
        role: 'ADMIN',
        firebaseUid: 'fb-orphan',
      });
    prisma.accountDeletionRecovery.count.mockResolvedValue(1);
    await expect(
      service.completeOperationalAccountDeletionRecovery(
        'rec-expired-partial',
        now,
      ),
    ).resolves.toEqual({
      deleted: true,
      message: 'Your account has been permanently deleted.',
    });
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-orphan' },
    });
    prisma.accountDeletionRecovery.count.mockResolvedValue(0);

    // Operational recovery refuses STARTED records whose Firebase identity was not deleted
    prisma.accountDeletionRecovery.updateMany.mockResolvedValueOnce({
      count: 0,
    });
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce({
      status: 'STARTED',
      lockUntil: new Date(0),
    });
    await expect(
      service.completeOperationalAccountDeletionRecovery('rec-started', now),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('serializes concurrent deletion requests from two administrators across separate service instances before calling Firebase', async () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    const users = new Map<
      string,
      { id: string; email: string; role: string; firebaseUid: string }
    >([
      [
        'admin-a',
        {
          id: 'admin-a',
          email: 'admin-a@example.com',
          role: 'ADMIN',
          firebaseUid: 'fb-admin-a',
        },
      ],
      [
        'admin-b',
        {
          id: 'admin-b',
          email: 'admin-b@example.com',
          role: 'ADMIN',
          firebaseUid: 'fb-admin-b',
        },
      ],
    ]);
    const recoveries = new Map<
      string,
      {
        id: string;
        tokenHash: string;
        userId: string;
        firebaseUid: string | null;
        email: string | null;
        userRole: string;
        status: string;
        expiresAt: Date;
        lockUntil: Date;
      }
    >();

    let txChain = Promise.resolve();
    const sharedPrisma = {
      $transaction: <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
        const next = txChain.then(() =>
          cb({
            acquireAdvisoryXactLock: jest.fn().mockResolvedValue(undefined),
            user: {
              findUnique: ({ where }: { where: { id: string } }) =>
                Promise.resolve(users.get(where.id) ?? null),
              count: ({ where }: { where: { role: string } }) =>
                Promise.resolve(
                  Array.from(users.values()).filter(
                    (u) => u.role === where.role,
                  ).length,
                ),
              delete: ({ where }: { where: { id: string } }) => {
                const deleted = users.get(where.id);
                users.delete(where.id);
                return Promise.resolve(deleted);
              },
            },
            accountDeletionRecovery: {
              findUnique: ({
                where,
              }: {
                where: { userId?: string; id?: string; tokenHash?: string };
              }) => {
                for (const r of recoveries.values()) {
                  if (
                    (where.userId && r.userId === where.userId) ||
                    (where.id && r.id === where.id) ||
                    (where.tokenHash && r.tokenHash === where.tokenHash)
                  ) {
                    return Promise.resolve(r);
                  }
                }
                return Promise.resolve(null);
              },
              count: ({ where }: { where: { userId: { not: string } } }) => {
                const blocking = Array.from(recoveries.values()).filter(
                  (r) =>
                    r.userRole === 'ADMIN' &&
                    r.userId !== where.userId.not &&
                    (r.status === 'FIREBASE_DELETED' ||
                      (r.status === 'STARTED' && r.lockUntil > now)),
                );
                return Promise.resolve(blocking.length);
              },
              upsert: (args: {
                where: { userId: string };
                create: {
                  tokenHash: string;
                  userId: string;
                  firebaseUid: string | null;
                  email: string | null;
                  userRole: string;
                  status: string;
                  expiresAt: Date;
                  lockUntil: Date;
                };
                update: {
                  tokenHash: string;
                  firebaseUid: string | null;
                  email: string | null;
                  userRole: string;
                  status: string;
                  expiresAt: Date;
                  lockUntil: Date;
                };
              }) => {
                const existing = Array.from(recoveries.values()).find(
                  (r) => r.userId === args.where.userId,
                );
                const rec = {
                  id: existing?.id ?? `rec-${args.create.userId}`,
                  ...args.create,
                };
                recoveries.set(rec.id, rec);
                return Promise.resolve(rec);
              },
              updateMany: ({
                where,
                data,
              }: {
                where: { id: string; lockUntil: Date };
                data: Partial<{
                  status: string;
                  lockUntil: Date;
                  email: string | null;
                  firebaseUid: string | null;
                }>;
              }) => {
                const rec = recoveries.get(where.id);
                if (
                  !rec ||
                  rec.lockUntil.getTime() !== where.lockUntil.getTime()
                ) {
                  return Promise.resolve({ count: 0 });
                }
                Object.assign(rec, data);
                return Promise.resolve({ count: 1 });
              },
            },
          }),
        );
        txChain = next.then(
          () => undefined,
          () => undefined,
        );
        return next;
      },
      accountDeletionRecovery: {
        updateMany: ({
          where,
          data,
        }: {
          where: { id: string; lockUntil: Date };
          data: Partial<{ status: string; lockUntil: Date }>;
        }) => {
          const rec = recoveries.get(where.id);
          if (!rec || rec.lockUntil.getTime() !== where.lockUntil.getTime()) {
            return Promise.resolve({ count: 0 });
          }
          Object.assign(rec, data);
          return Promise.resolve({ count: 1 });
        },
      },
    };

    const sharedFirebaseAdmin = {
      deleteUserIfExists: jest.fn(
        () =>
          new Promise<'deleted'>((resolve) =>
            setTimeout(() => resolve('deleted'), 20),
          ),
      ),
    };

    // Two independent service instances sharing PostgreSQL state & advisory lock
    const instanceA = new AuthService(
      sharedPrisma as unknown as PrismaService,
      jwtService as unknown as JwtService,
      emailService as unknown as EmailService,
      sharedFirebaseAdmin as unknown as FirebaseAdminService,
    );
    const instanceB = new AuthService(
      sharedPrisma as unknown as PrismaService,
      jwtService as unknown as JwtService,
      emailService as unknown as EmailService,
      sharedFirebaseAdmin as unknown as FirebaseAdminService,
    );

    const [resultA, resultB] = await Promise.allSettled([
      instanceA.deleteAccount('admin-a', true, undefined, now),
      instanceB.deleteAccount('admin-b', true, undefined, now),
    ]);

    expect(resultA.status).toBe('fulfilled');
    expect(resultB.status).toBe('rejected');
    expect((resultB as PromiseRejectedResult).reason).toBeInstanceOf(
      ConflictException,
    );
    // Only the winning admin reached Firebase deletion; the last remaining admin never lost Firebase auth or DB record
    expect(sharedFirebaseAdmin.deleteUserIfExists).toHaveBeenCalledTimes(1);
    expect(sharedFirebaseAdmin.deleteUserIfExists).toHaveBeenCalledWith(
      'fb-admin-a',
      'admin-a@example.com',
    );
    expect(users.has('admin-a')).toBe(false);
    expect(users.has('admin-b')).toBe(true);
  });

  it('aborts recovery and deletion when Firebase UID or email identity mismatches or user already deleted', async () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    const token = 'identity-check-recovery-token-0123456789abcdef';

    // User identity mismatch blocks Firebase and DB deletion
    prisma.accountDeletionRecovery.updateMany.mockResolvedValueOnce({
      count: 1,
    });
    prisma.accountDeletionRecovery.findUnique.mockResolvedValueOnce({
      id: 'rec-mismatch',
      userId: 'user-mismatch',
      firebaseUid: 'fb-old',
      email: 'old@example.com',
      status: 'STARTED',
      expiresAt: new Date('2026-12-12T12:00:00.000Z'),
      lockUntil: new Date(now.getTime() + 120_000),
    });
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'user-mismatch',
      email: 'reused-email@example.com',
      role: 'USER',
      firebaseUid: 'fb-new-owner',
    });

    await expect(
      service.recoverAccountDeletion(token, now),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(firebaseAdmin.deleteUserIfExists).not.toHaveBeenCalled();
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it('serializes concurrent deletion requests from two administrators across separate service instances before calling Firebase', async () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    const users = new Map<
      string,
      { id: string; email: string; role: string; firebaseUid: string }
    >([
      [
        'admin-a',
        {
          id: 'admin-a',
          email: 'admin-a@example.com',
          role: 'ADMIN',
          firebaseUid: 'fb-admin-a',
        },
      ],
      [
        'admin-b',
        {
          id: 'admin-b',
          email: 'admin-b@example.com',
          role: 'ADMIN',
          firebaseUid: 'fb-admin-b',
        },
      ],
    ]);
    const recoveries = new Map<
      string,
      {
        id: string;
        tokenHash: string;
        userId: string;
        firebaseUid: string | null;
        email: string | null;
        userRole: string;
        status: string;
        expiresAt: Date;
        lockUntil: Date;
      }
    >();

    let txChain = Promise.resolve();
    const sharedPrisma = {
      $transaction: <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => {
        const next = txChain.then(() =>
          cb({
            acquireAdvisoryXactLock: jest.fn().mockResolvedValue(undefined),
            user: {
              findUnique: ({ where }: { where: { id: string } }) =>
                Promise.resolve(users.get(where.id) ?? null),
              count: ({ where }: { where: { role: string } }) =>
                Promise.resolve(
                  Array.from(users.values()).filter(
                    (u) => u.role === where.role,
                  ).length,
                ),
              delete: ({ where }: { where: { id: string } }) => {
                const deleted = users.get(where.id);
                users.delete(where.id);
                return Promise.resolve(deleted);
              },
            },
            accountDeletionRecovery: {
              findUnique: ({
                where,
              }: {
                where: { userId?: string; id?: string; tokenHash?: string };
              }) => {
                for (const r of recoveries.values()) {
                  if (
                    (where.userId && r.userId === where.userId) ||
                    (where.id && r.id === where.id) ||
                    (where.tokenHash && r.tokenHash === where.tokenHash)
                  ) {
                    return Promise.resolve(r);
                  }
                }
                return Promise.resolve(null);
              },
              count: ({ where }: { where: { userId: { not: string } } }) => {
                const blocking = Array.from(recoveries.values()).filter(
                  (r) =>
                    r.userRole === 'ADMIN' &&
                    r.userId !== where.userId.not &&
                    (r.status === 'FIREBASE_DELETED' ||
                      (r.status === 'STARTED' && r.lockUntil > now)),
                );
                return Promise.resolve(blocking.length);
              },
              upsert: (args: {
                where: { userId: string };
                create: {
                  tokenHash: string;
                  userId: string;
                  firebaseUid: string | null;
                  email: string | null;
                  userRole: string;
                  status: string;
                  expiresAt: Date;
                  lockUntil: Date;
                };
                update: {
                  tokenHash: string;
                  firebaseUid: string | null;
                  email: string | null;
                  userRole: string;
                  status: string;
                  expiresAt: Date;
                  lockUntil: Date;
                };
              }) => {
                const existing = Array.from(recoveries.values()).find(
                  (r) => r.userId === args.where.userId,
                );
                const rec = {
                  id: existing?.id ?? `rec-${args.create.userId}`,
                  ...args.create,
                };
                recoveries.set(rec.id, rec);
                return Promise.resolve(rec);
              },
              updateMany: ({
                where,
                data,
              }: {
                where: { id: string; lockUntil: Date };
                data: Partial<{
                  status: string;
                  lockUntil: Date;
                  email: string | null;
                  firebaseUid: string | null;
                }>;
              }) => {
                const rec = recoveries.get(where.id);
                if (
                  !rec ||
                  rec.lockUntil.getTime() !== where.lockUntil.getTime()
                ) {
                  return Promise.resolve({ count: 0 });
                }
                Object.assign(rec, data);
                return Promise.resolve({ count: 1 });
              },
            },
          }),
        );
        txChain = next.then(
          () => undefined,
          () => undefined,
        );
        return next;
      },
      accountDeletionRecovery: {
        updateMany: ({
          where,
          data,
        }: {
          where: { id: string; lockUntil: Date };
          data: Partial<{ status: string; lockUntil: Date }>;
        }) => {
          const rec = recoveries.get(where.id);
          if (!rec || rec.lockUntil.getTime() !== where.lockUntil.getTime()) {
            return Promise.resolve({ count: 0 });
          }
          Object.assign(rec, data);
          return Promise.resolve({ count: 1 });
        },
      },
    };

    const sharedFirebaseAdmin = {
      deleteUserIfExists: jest.fn(
        () =>
          new Promise<'deleted'>((resolve) =>
            setTimeout(() => resolve('deleted'), 20),
          ),
      ),
    };

    // Two independent service instances sharing PostgreSQL state & advisory lock
    const instanceA = new AuthService(
      sharedPrisma as unknown as PrismaService,
      jwtService as unknown as JwtService,
      emailService as unknown as EmailService,
      sharedFirebaseAdmin as unknown as FirebaseAdminService,
    );
    const instanceB = new AuthService(
      sharedPrisma as unknown as PrismaService,
      jwtService as unknown as JwtService,
      emailService as unknown as EmailService,
      sharedFirebaseAdmin as unknown as FirebaseAdminService,
    );

    const [resultA, resultB] = await Promise.allSettled([
      instanceA.deleteAccount('admin-a', true, undefined, now),
      instanceB.deleteAccount('admin-b', true, undefined, now),
    ]);

    expect(resultA.status).toBe('fulfilled');
    expect(resultB.status).toBe('rejected');
    expect((resultB as PromiseRejectedResult).reason).toBeInstanceOf(
      ConflictException,
    );
    // Only the winning admin reached Firebase deletion; the last remaining admin never lost Firebase auth or DB record
    expect(sharedFirebaseAdmin.deleteUserIfExists).toHaveBeenCalledTimes(1);
    expect(sharedFirebaseAdmin.deleteUserIfExists).toHaveBeenCalledWith(
      'fb-admin-a',
      'admin-a@example.com',
    );
    expect(users.has('admin-a')).toBe(false);
    expect(users.has('admin-b')).toBe(true);
  });

  it('uses a generic response when no recovery account exists', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    const result = await service.forgotPassword({
      email: 'nobody@example.com',
    });

    expect(result.message).toBe(
      'If an account exists for that email, and email delivery is available, reset instructions will arrive shortly.',
    );
    expect(emailService.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('rejects recovery requests while password reset is disabled', async () => {
    process.env.PASSWORD_RESET_ENABLED = 'false';

    await expect(
      service.forgotPassword({ email: 'member@example.com' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      service.resetPassword({ token: 'reset-token', password: 'new-password' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.passwordResetToken.findUnique).not.toHaveBeenCalled();
  });

  it('returns a generic recovery response when email delivery fails', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      password: 'legacy-hash',
    });
    emailService.sendPasswordResetEmail.mockResolvedValue(false);

    const result = await service.forgotPassword({
      email: 'MEMBER@example.com',
    });

    expect(result.message).toBe(
      'If an account exists for that email, and email delivery is available, reset instructions will arrive shortly.',
    );
    expect(prisma.passwordResetToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        expiresAt: expect.any(Date),
      }),
    });
  });

  it('does not send legacy reset email for Firebase-linked accounts', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'member@example.com',
      password: null,
      firebaseUid: 'firebase-user-1',
    });

    await service.forgotPassword({ email: 'member@example.com' });

    expect(emailService.sendPasswordResetEmail).not.toHaveBeenCalled();
    expect(prisma.passwordResetToken.create).not.toHaveBeenCalled();
  });

  it('invalidates existing sessions while resetting a password', async () => {
    prisma.passwordResetToken.findUnique.mockResolvedValue({
      id: 'reset-1',
      userId: 'user-1',
      expiresAt: new Date(Date.now() + 60_000),
    });
    prisma.$transaction.mockResolvedValue([]);

    await expect(
      service.resetPassword({ token: 'reset-token', password: 'new-password' }),
    ).resolves.toEqual({
      message: 'Your password has been reset. You can now sign in.',
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: {
        password: expect.any(String),
        tokenVersion: { increment: 1 },
      },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
