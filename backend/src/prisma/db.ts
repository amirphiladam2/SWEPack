import 'dotenv/config';
import type { Contract } from './contract.d.js';
import contractJson from './contract.json';

export type { Contract };

type PostgresStaticModule = typeof import('@prisma/orm-postgres/static');
type PostgresRuntimeModule = typeof import('@prisma/orm-postgres/runtime');

let cachedContract: Contract | null = null;
let cachedClient: unknown = null;

export type Prisma8ClientDeps = {
  loadContractFromJson?: () => Promise<
    PostgresStaticModule['contractFromJson']
  >;
  loadPostgres?: () => Promise<PostgresRuntimeModule['default']>;
};

export async function getContract(deps?: Prisma8ClientDeps): Promise<Contract> {
  if (!cachedContract) {
    const contractFromJson = deps?.loadContractFromJson
      ? await deps.loadContractFromJson()
      : (await import('@prisma/orm-postgres/static')).contractFromJson;
    cachedContract = contractFromJson<Contract>(contractJson);
  }
  return cachedContract;
}

export async function getPrisma8Client(
  url?: string,
  max?: number,
  deps?: Prisma8ClientDeps,
): Promise<unknown> {
  if (!cachedClient) {
    const contract = await getContract(deps);
    const postgres = deps?.loadPostgres
      ? await deps.loadPostgres()
      : (await import('@prisma/orm-postgres/runtime')).default;

    const dbUrl = url ?? process.env.DATABASE_URL;
    let poolMax = 5;
    if (max !== undefined) {
      poolMax = max;
    } else if (process.env.DB_POOL_MAX !== undefined) {
      const parsed = Number(process.env.DB_POOL_MAX);
      if (Number.isInteger(parsed) && parsed > 0) {
        poolMax = parsed;
      }
    }

    let idleTimeoutMillis = 15000;
    if (process.env.DB_POOL_IDLE_TIMEOUT !== undefined) {
      const parsed = Number(process.env.DB_POOL_IDLE_TIMEOUT);
      if (Number.isInteger(parsed) && parsed >= 0) {
        idleTimeoutMillis = parsed;
      }
    }

    let connectionTimeoutMillis = 5000;
    if (process.env.DB_POOL_CONNECTION_TIMEOUT !== undefined) {
      const parsed = Number(process.env.DB_POOL_CONNECTION_TIMEOUT);
      if (Number.isInteger(parsed) && parsed > 0) {
        connectionTimeoutMillis = parsed;
      }
    }

    cachedClient = postgres({
      contract,
      ...(dbUrl ? { url: dbUrl } : {}),
      poolOptions: {
        max: poolMax,
        idleTimeoutMillis,
        connectionTimeoutMillis,
      },
    });
  }
  return cachedClient;
}
