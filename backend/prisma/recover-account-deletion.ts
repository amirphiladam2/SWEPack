import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma/prisma.service';

type IncompleteRecord = {
  id: string;
  userId: string;
  userRole: string;
  status: string;
  expiresAt: Date;
  createdAt: Date;
  lastError: string | null;
};

function parseArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1 || index + 1 >= process.argv.length) {
    return undefined;
  }
  return process.argv[index + 1];
}

async function runOperatorRecovery() {
  const listOnly = process.argv.includes('--list');
  const recoveryId = parseArg('--recovery-id')?.trim();

  if (!listOnly && !recoveryId) {
    throw new Error(
      'Specify either --list or --recovery-id <id> (with RECOVERY_OPERATOR_CONFIRM=true).',
    );
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['warn', 'error'],
  });

  try {
    const prisma = app.get(PrismaService);
    const authService = app.get(AuthService);

    if (listOnly) {
      const records = (await prisma.accountDeletionRecovery.findMany({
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
      })) as IncompleteRecord[];

      console.log(
        JSON.stringify(
          {
            incompleteCount: records.length,
            records: records.map((r) => ({
              id: r.id,
              userId: r.userId,
              userRole: r.userRole,
              status: r.status,
              tokenExpired: r.expiresAt <= new Date(),
              expiresAt: r.expiresAt.toISOString(),
              createdAt: r.createdAt.toISOString(),
              lastError: r.lastError,
            })),
          },
          null,
          2,
        ),
      );
      return;
    }

    if (process.env.RECOVERY_OPERATOR_CONFIRM !== 'true') {
      throw new Error(
        'Set RECOVERY_OPERATOR_CONFIRM=true before executing operational account deletion recovery.',
      );
    }

    const result = await authService.completeOperationalAccountDeletionRecovery(
      recoveryId!,
    );
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await app.close();
  }
}

runOperatorRecovery().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Operational recovery failed.',
  );
  process.exit(1);
});
