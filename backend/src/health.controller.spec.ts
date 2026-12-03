import { ServiceUnavailableException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { PrismaService } from './prisma/prisma.service';

describe('HealthController', () => {
  let controller: HealthController;
  let prismaService: PrismaService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: PrismaService,
          useValue: {
            $queryRaw: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<HealthController>(HealthController);
    prismaService = module.get<PrismaService>(PrismaService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should return ok when database query succeeds', async () => {
    (prismaService.$queryRaw as jest.Mock).mockResolvedValueOnce([{ result: 1 }]);

    const response = await controller.check();
    expect(response.status).toBe('ok');
    expect(response.database).toBe('ok');
    expect(response.timestamp).toBeDefined();
    expect(prismaService.$queryRaw).toHaveBeenCalled();
  });

  it('should throw ServiceUnavailableException when database query fails', async () => {
    (prismaService.$queryRaw as jest.Mock).mockRejectedValueOnce(new Error('Connection failed'));

    await expect(controller.check()).rejects.toThrow(ServiceUnavailableException);
  });
});
