import 'dotenv/config';
import type { Contract } from './contract.d.js';
import contractJson from './contract.json';

export type { Contract };

let cachedContract: any = null;
let cachedClient: any = null;

export async function getContract(): Promise<Contract> {
  if (!cachedContract) {
    const { contractFromJson } = await import('@prisma/orm-postgres/static');
    cachedContract = contractFromJson(contractJson as any);
  }
  return cachedContract;
}

export async function getPrisma8Client(url?: string, max?: number) {
  if (!cachedClient) {
    const contract = await getContract();
    const { default: postgres } = await import('@prisma/orm-postgres/runtime');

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
