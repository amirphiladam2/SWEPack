import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { FirebaseAdminService } from './firebase-admin.service';

describe('FirebaseAdminService', () => {
  it('deletes an existing Firebase user and treats auth/user-not-found as already deleted', async () => {
    const service = new FirebaseAdminService();
    const getUser = jest.fn();
    const deleteUser = jest.fn();
    jest.spyOn(service, 'auth', 'get').mockReturnValue({
      getUser,
      deleteUser,
    } as never);

    getUser.mockResolvedValueOnce({
      uid: 'fb-uid-1',
      email: 'Member@Example.com',
    });
    deleteUser.mockResolvedValueOnce(undefined);
    await expect(
      service.deleteUserIfExists('fb-uid-1', 'member@example.com'),
    ).resolves.toBe('deleted');
    expect(getUser).toHaveBeenCalledWith('fb-uid-1');
    expect(deleteUser).toHaveBeenCalledWith('fb-uid-1');

    getUser.mockRejectedValueOnce(
      Object.assign(new Error('No user record'), {
        code: 'auth/user-not-found',
      }),
    );
    await expect(
      service.deleteUserIfExists('fb-uid-missing', 'member@example.com'),
    ).resolves.toBe('not_found');

    deleteUser.mockRejectedValueOnce(
      Object.assign(new Error('No user record'), {
        code: 'auth/user-not-found',
      }),
    );
    await expect(service.deleteUserIfExists('fb-uid-missing-2')).resolves.toBe(
      'not_found',
    );

    deleteUser.mockRejectedValueOnce(new Error('Upstream timeout'));
    await expect(
      service.deleteUserIfExists('fb-uid-transient'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('refuses deletion when Firebase identity email differs from the deletion target', async () => {
    const service = new FirebaseAdminService();
    const getUser = jest.fn().mockResolvedValue({
      uid: 'fb-uid-reused',
      email: 'different-person@example.com',
    });
    const deleteUser = jest.fn();
    jest.spyOn(service, 'auth', 'get').mockReturnValue({
      getUser,
      deleteUser,
    } as never);

    await expect(
      service.deleteUserIfExists('fb-uid-reused', 'original@example.com'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(deleteUser).not.toHaveBeenCalled();

    getUser.mockRejectedValueOnce(new Error('Firebase RPC failure'));
    await expect(
      service.deleteUserIfExists('fb-uid-error', 'original@example.com'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
