jest.mock('@nestjs/jwt', () => ({
  JwtService: class JwtService {},
}));

jest.mock('@nestjs/core', () => ({
  NestFactory: {
    createApplicationContext: jest.fn(),
  },
}));

jest.mock('../app.module', () => ({
  AppModule: class MockAppModule {},
}));

import { NestFactory } from '@nestjs/core';
import { runOperatorRecovery } from '../../prisma/recover-account-deletion';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';

describe('recover-account-deletion CLI', () => {
  const prisma = {
    accountDeletionRecovery: {
      findMany: jest.fn(),
    },
  };
  const authService = {
    completeOperationalAccountDeletionRecovery: jest.fn(),
  };
  const appClose = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    appClose.mockResolvedValue(undefined);
    jest.spyOn(NestFactory, 'createApplicationContext').mockResolvedValue({
      get: (token: unknown) => {
        if (token === PrismaService) return prisma;
        if (token === AuthService) return authService;
        return null;
      },
      close: appClose,
    } as never);
  });

  it('requires --list or --recovery-id before creating an application context', async () => {
    const createSpy = jest.spyOn(NestFactory, 'createApplicationContext');
    await expect(
      runOperatorRecovery(['node', 'recover-account-deletion.ts'], {}),
    ).rejects.toThrow('Specify either --list or --recovery-id <id>');
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('lists FIREBASE_DELETED incomplete recovery records without mutating data', async () => {
    prisma.accountDeletionRecovery.findMany.mockResolvedValueOnce([
      {
        id: 'rec-1',
        userId: 'user-1',
        userRole: 'USER',
        status: 'FIREBASE_DELETED',
        expiresAt: new Date('2099-01-01T00:00:00.000Z'),
        createdAt: new Date('2026-12-11T12:00:00.000Z'),
        lastError: 'Connection timeout',
      },
    ]);
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);

    try {
      await runOperatorRecovery(
        ['node', 'recover-account-deletion.ts', '--list'],
        {},
      );
      expect(prisma.accountDeletionRecovery.findMany).toHaveBeenCalledWith({
        where: { status: 'FIREBASE_DELETED' },
        select: {
          id: true,
          userId: true,
          userRole: true,
          status: true,
          expiresAt: true,
          createdAt: true,
          lastError: true,
        },
        orderBy: { createdAt: 'asc' },
      });
      const output = JSON.parse(String(logSpy.mock.calls[0][0])) as {
        incompleteCount: number;
        records: Array<{ id: string; tokenExpired: boolean }>;
      };
      expect(output.incompleteCount).toBe(1);
      expect(output.records[0]).toMatchObject({
        id: 'rec-1',
        tokenExpired: false,
      });
      expect(
        authService.completeOperationalAccountDeletionRecovery,
      ).not.toHaveBeenCalled();
      expect(appClose).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('requires RECOVERY_OPERATOR_CONFIRM=true before executing operational recovery', async () => {
    await expect(
      runOperatorRecovery(
        ['node', 'recover-account-deletion.ts', '--recovery-id', 'rec-1'],
        {},
      ),
    ).rejects.toThrow('Set RECOVERY_OPERATOR_CONFIRM=true');
    expect(
      authService.completeOperationalAccountDeletionRecovery,
    ).not.toHaveBeenCalled();
    expect(appClose).toHaveBeenCalledTimes(1);
  });

  it('completes operational recovery when --recovery-id and RECOVERY_OPERATOR_CONFIRM=true are provided', async () => {
    authService.completeOperationalAccountDeletionRecovery.mockResolvedValueOnce(
      {
        deleted: true,
        message: 'Your account has been permanently deleted.',
      },
    );
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);

    try {
      await runOperatorRecovery(
        ['node', 'recover-account-deletion.ts', '--recovery-id', 'rec-1'],
        { RECOVERY_OPERATOR_CONFIRM: 'true' },
      );
      expect(
        authService.completeOperationalAccountDeletionRecovery,
      ).toHaveBeenCalledWith('rec-1');
      expect(appClose).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });
});
