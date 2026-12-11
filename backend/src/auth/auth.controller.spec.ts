import { Test, TestingModule } from '@nestjs/testing';

jest.mock('./jwt-auth.guard', () => ({
  JwtAuthGuard: class JwtAuthGuard {},
}));
jest.mock('@nestjs/jwt', () => ({
  JwtService: class JwtService {},
}));
jest.mock('@nestjs/throttler', () => ({
  ThrottlerGuard: class ThrottlerGuard {},
  Throttle: () => () => undefined,
}));

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GithubOAuthService } from './github-oauth.service';

describe('AuthController', () => {
  let controller: AuthController;
  const authService = {
    prepareAccountDeletionRecovery: jest.fn(),
    deleteAccount: jest.fn(),
    recoverAccountDeletion: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: GithubOAuthService, useValue: {} },
      ],
    }).compile();

    controller = module.get<AuthController>(AuthController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('exposes immediate account deletion and token-based recovery endpoints without legacy scheduling or cron methods', () => {
    const methods = Object.getOwnPropertyNames(
      Object.getPrototypeOf(controller),
    );
    expect(methods).toEqual(
      expect.arrayContaining([
        'prepareAccountDeletionRecovery',
        'deleteAccount',
        'recoverAccountDeletion',
      ]),
    );
    expect(methods).not.toContain('getAccountDeletionRequest');
    expect(methods).not.toContain('requestAccountDeletion');
    expect(methods).not.toContain('cancelAccountDeletion');
    expect(methods).not.toContain('processScheduledAccountDeletions');
  });

  it('delegates deletion-intent preparation, immediate account deletion, and recovery token completion', async () => {
    const expiresAt = new Date('2026-12-12T12:00:00.000Z');
    authService.prepareAccountDeletionRecovery.mockResolvedValueOnce({
      recoveryToken: 'opaque-token-123456789012345678901234567890',
      expiresAt,
    });
    const deletedResponse = {
      deleted: true as const,
      message: 'Your account has been permanently deleted.',
    };
    authService.deleteAccount.mockResolvedValueOnce(deletedResponse);
    authService.recoverAccountDeletion.mockResolvedValueOnce(deletedResponse);

    await expect(
      controller.prepareAccountDeletionRecovery(
        { user: { userId: 'user-1' } } as never,
        { confirmed: true },
      ),
    ).resolves.toEqual({
      recoveryToken: 'opaque-token-123456789012345678901234567890',
      expiresAt,
    });
    expect(authService.prepareAccountDeletionRecovery).toHaveBeenCalledWith(
      'user-1',
      true,
    );

    await expect(
      controller.deleteAccount(
        { user: { userId: 'user-1' } } as never,
        { confirmed: true },
        'prepared-recovery-token',
      ),
    ).resolves.toEqual(deletedResponse);
    expect(authService.deleteAccount).toHaveBeenCalledWith(
      'user-1',
      true,
      'prepared-recovery-token',
    );

    await expect(
      controller.recoverAccountDeletion({
        recoveryToken: 'opaque-token-123456789012345678901234567890',
      }),
    ).resolves.toEqual(deletedResponse);
    expect(authService.recoverAccountDeletion).toHaveBeenCalledWith(
      'opaque-token-123456789012345678901234567890',
    );
  });
});
