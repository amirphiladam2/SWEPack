import type { Prisma8ClientDeps } from './db';

type DbModule = {
  getPrisma8Client: (
    url?: string,
    max?: number,
    deps?: Prisma8ClientDeps,
  ) => Promise<unknown>;
};

describe('getPrisma8Client pool timeout configuration', () => {
  const originalTimeout = process.env.DB_POOL_CONNECTION_TIMEOUT;
  const originalDatabaseUrl = process.env.DATABASE_URL;

  afterEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    if (originalTimeout === undefined) {
      delete process.env.DB_POOL_CONNECTION_TIMEOUT;
    } else {
      process.env.DB_POOL_CONNECTION_TIMEOUT = originalTimeout;
    }
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  async function loadClientWithTimeout(envValue?: string) {
    jest.resetModules();
    const postgresMock = jest.fn(() => ({
      query: jest.fn(),
      close: jest.fn(),
    }));
    const contractFromJsonMock = jest.fn(() => ({ mockedContract: true }));

    jest.doMock('dotenv/config', () => ({}));

    if (envValue === undefined) {
      delete process.env.DB_POOL_CONNECTION_TIMEOUT;
    } else {
      process.env.DB_POOL_CONNECTION_TIMEOUT = envValue;
    }
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/test';

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const dbModule = require('./db') as DbModule;
    await dbModule.getPrisma8Client(undefined, undefined, {
      loadContractFromJson: () =>
        Promise.resolve(contractFromJsonMock as never),
      loadPostgres: () => Promise.resolve(postgresMock as never),
    });

    return postgresMock;
  }

  it('accepts DB_POOL_CONNECTION_TIMEOUT=15000 and forwards it to poolOptions', async () => {
    const postgresMock = await loadClientWithTimeout('15000');

    expect(postgresMock).toHaveBeenCalledTimes(1);
    const firstCall = postgresMock.mock.calls[0] as unknown[];
    expect(firstCall[0]).toMatchObject({
      poolOptions: {
        connectionTimeoutMillis: 15000,
      },
    });
  });

  it.each([undefined, '', 'not-a-number', '0', '-500', '15000.5'])(
    'falls back to 5000 ms for invalid DB_POOL_CONNECTION_TIMEOUT=%p',
    async (invalidValue) => {
      const postgresMock = await loadClientWithTimeout(invalidValue);

      expect(postgresMock).toHaveBeenCalledTimes(1);
      const firstCall = postgresMock.mock.calls[0] as unknown[];
      expect(firstCall[0]).toMatchObject({
        poolOptions: {
          connectionTimeoutMillis: 5000,
        },
      });
    },
  );
});
