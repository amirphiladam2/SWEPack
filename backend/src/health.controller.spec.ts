import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { PrismaService } from './prisma/prisma.service';

describe('HealthController', () => {
  let controller: HealthController;
  let queryRawMock: jest.Mock;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(async () => {
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    queryRawMock = jest.fn();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: PrismaService,
          useValue: {
            $queryRaw: queryRawMock,
          },
        },
      ],
    }).compile();

    controller = module.get<HealthController>(HealthController);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should return ok when database query succeeds without logging errors', async () => {
    queryRawMock.mockResolvedValueOnce([{ result: 1 }]);

    const response = await controller.check();
    expect(response.status).toBe('ok');
    expect(response.database).toBe('ok');
    expect(response.timestamp).toBeDefined();
    expect(queryRawMock).toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('should throw ServiceUnavailableException and log sanitized diagnostics when database query fails', async () => {
    const dbError = Object.assign(
      new Error(
        'Connection failed for postgresql://dbuser:supersecret123@db.example.com:5432/swepack Bearer tok-123 password=pwvalue PARAMETERS: ($1="alice@example.com")',
      ),
      {
        name: 'SqlConnectionError',
        kind: 'sql_connection',
        transient: false,
        cause: { code: 'ETIMEDOUT' },
      },
    );
    queryRawMock.mockRejectedValueOnce(dbError);

    let thrown: unknown;
    try {
      await controller.check();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ServiceUnavailableException);
    expect((thrown as ServiceUnavailableException).getResponse()).toEqual({
      status: 'error',
      database: 'unavailable',
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [firstCall] = warnSpy.mock.calls as Array<[string]>;
    const logged = firstCall?.[0] ?? '';
    expect(logged).toContain('Database health check failed:');
    expect(logged).toContain('"name":"SqlConnectionError"');
    expect(logged).toContain('"kind":"sql_connection"');
    expect(logged).toContain('"code":"ETIMEDOUT"');
    expect(logged).toContain('"transient":false');
    expect(logged).toContain('[REDACTED_URL]');
    expect(logged).toContain('Bearer [REDACTED]');
    expect(logged).toContain('password=[REDACTED]');
    expect(logged).toContain('PARAMETERS: [REDACTED]');
    expect(logged).not.toContain('dbuser');
    expect(logged).not.toContain('supersecret123');
    expect(logged).not.toContain('tok-123');
    expect(logged).not.toContain('pwvalue');
    expect(logged).not.toContain('alice@example.com');
  });
});
