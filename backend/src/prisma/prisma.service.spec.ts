import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '../../generated/prisma/client';
import { ResourcesService } from '../resources/resources.service';
import { isTransientConnectionError, PrismaService } from './prisma.service';

describe('PrismaService', () => {
  let service: PrismaService;

  beforeAll(() => {
    process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [PrismaService],
    }).compile();

    service = module.get<PrismaService>(PrismaService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('isTransientConnectionError', () => {
    it('should return true for SqlConnectionError with transient: true', () => {
      const err = {
        name: 'SqlConnectionError',
        kind: 'sql_connection',
        transient: true,
        message: 'SqlConnectionError: read ECONNRESET',
      };
      expect(isTransientConnectionError(err)).toBe(true);
    });

    it('should return true when nested cause has transient error', () => {
      const err = {
        message: 'Query failed',
        cause: {
          kind: 'sql_connection',
          transient: true,
        },
      };
      expect(isTransientConnectionError(err)).toBe(true);
    });

    it('should return true for message containing ECONNRESET / ETIMEDOUT / connection reset', () => {
      expect(
        isTransientConnectionError(new Error('SqlConnectionError: read ECONNRESET')),
      ).toBe(true);
      expect(
        isTransientConnectionError(new Error('SqlConnectionError: connect ETIMEDOUT')),
      ).toBe(true);
      expect(
        isTransientConnectionError(new Error('SqlConnectionError: Connection terminated unexpectedly')),
      ).toBe(true);
    });

    it('should return false for non-transient connection errors', () => {
      const err = {
        kind: 'sql_connection',
        transient: false,
        message: 'Authentication failed for user',
      };
      expect(isTransientConnectionError(err)).toBe(false);
    });

    it('should return false for query constraint or syntax errors', () => {
      expect(isTransientConnectionError({ code: '23505', message: 'duplicate key' })).toBe(false);
      expect(isTransientConnectionError(new Error('syntax error at or near "SELCT"'))).toBe(false);
      expect(isTransientConnectionError(null)).toBe(false);
      expect(isTransientConnectionError(undefined)).toBe(false);
      expect(isTransientConnectionError('some error string')).toBe(false);
    });
  });

  describe('$queryRaw', () => {
    let mockSql: jest.Mock;
    let mockReturnsRow: jest.Mock;
    let mockBuild: jest.Mock;
    let mockQuery: jest.Mock;
    let mockDb: any;

    beforeEach(() => {
      mockBuild = jest.fn().mockReturnValue({ ast: 'plan', params: [], meta: {} });
      mockReturnsRow = jest.fn().mockReturnValue({ build: mockBuild });
      mockSql = jest.fn().mockReturnValue({ returnsRow: mockReturnsRow });
      mockQuery = jest.fn().mockResolvedValue([{ result: 1 }]);
      mockDb = {
        raw: { sql: mockSql },
        query: mockQuery,
      };
      jest.spyOn(service, 'getDb').mockResolvedValue(mockDb);
    });

    it('should support tagged template literals without parameters (e.g. SELECT 1)', async () => {
      const result = await service.$queryRaw`SELECT 1`;

      expect(mockSql).toHaveBeenCalledWith(['SELECT 1']);
      expect(mockReturnsRow).toHaveBeenCalledWith({});
      expect(mockBuild).toHaveBeenCalled();
      expect(mockQuery).toHaveBeenCalledWith({ ast: 'plan', params: [], meta: {} });
      expect(result).toEqual([{ result: 1 }]);
    });

    it('should support tagged template literals with parameters (e.g. SELECT ${val})', async () => {
      const val = 42;
      const result = await service.$queryRaw`SELECT ${val} as val`;

      expect(mockSql).toHaveBeenCalledWith(['SELECT ', ' as val'], 42);
      expect(mockReturnsRow).toHaveBeenCalledWith({});
      expect(mockBuild).toHaveBeenCalled();
      expect(result).toEqual([{ result: 1 }]);
    });

    it('should support plain string queries', async () => {
      const result = await service.$queryRaw('SELECT 1');

      expect(mockSql).toHaveBeenCalledWith(['SELECT 1']);
      expect(result).toEqual([{ result: 1 }]);
    });

    it('should support Sql objects with strings and values arrays', async () => {
      const sqlObj = { strings: ['SELECT ', ''], values: [1] };
      const result = await service.$queryRaw(sqlObj);

      expect(mockSql).toHaveBeenCalledWith(['SELECT ', ''], 1);
      expect(result).toEqual([{ result: 1 }]);
    });

    it('should retry once on transient connection error and succeed on second attempt', async () => {
      const transientErr = { kind: 'sql_connection', transient: true, message: 'read ECONNRESET' };
      mockQuery
        .mockRejectedValueOnce(transientErr)
        .mockResolvedValueOnce([{ result: 'recovered' }]);

      const result = await service.$queryRaw`SELECT 1`;

      expect(mockQuery).toHaveBeenCalledTimes(2);
      expect(result).toEqual([{ result: 'recovered' }]);
    });

    it('should throw immediately on non-transient errors without retry', async () => {
      const syntaxErr = new Error('syntax error at or near "SELCT"');
      mockQuery.mockRejectedValueOnce(syntaxErr);

      await expect(service.$queryRaw`SELCT 1`).rejects.toThrow('syntax error at or near "SELCT"');
      expect(mockQuery).toHaveBeenCalledTimes(1);
    });

    it('should throw if transient error persists after 1 retry', async () => {
      const transientErr = { kind: 'sql_connection', transient: true, message: 'read ECONNRESET' };
      mockQuery.mockRejectedValue(transientErr);

      await expect(service.$queryRaw`SELECT 1`).rejects.toEqual(transientErr);
      expect(mockQuery).toHaveBeenCalledTimes(2);
    });
  });

  describe('Transient Connection Retry Behavior', () => {
    let mockCollection: any;
    let mockDb: any;

    beforeEach(() => {
      mockCollection = {
        where: jest.fn().mockReturnThis(),
        include: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        offset: jest.fn().mockReturnThis(),
        first: jest.fn(),
        all: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        aggregate: jest.fn(),
      };
      mockDb = {
        orm: {
          public: {
            User: mockCollection,
          },
        },
      };
      jest.spyOn(service, 'getDb').mockResolvedValue(mockDb);
    });

    it('should retry findMany once on transient connection error and return data', async () => {
      const transientErr = { kind: 'sql_connection', transient: true, message: 'read ECONNRESET' };
      mockCollection.all
        .mockRejectedValueOnce(transientErr)
        .mockResolvedValueOnce([{ id: 'u1', email: 'test@example.com' }]);

      const result = await service.user.findMany();
      expect(mockCollection.all).toHaveBeenCalledTimes(2);
      expect(result).toEqual([{ id: 'u1', email: 'test@example.com' }]);
    });

    it('should retry findFirst once on transient connection error and return data', async () => {
      const transientErr = { kind: 'sql_connection', transient: true, message: 'read ECONNRESET' };
      mockCollection.first
        .mockRejectedValueOnce(transientErr)
        .mockResolvedValueOnce({ id: 'u1', email: 'test@example.com' });

      const result = await service.user.findFirst({ where: { id: 'u1' } });
      expect(mockCollection.first).toHaveBeenCalledTimes(2);
      expect(result).toEqual({ id: 'u1', email: 'test@example.com' });
    });

    it('should retry findUnique once on transient connection error and return data', async () => {
      const transientErr = { kind: 'sql_connection', transient: true, message: 'read ECONNRESET' };
      mockCollection.first
        .mockRejectedValueOnce(transientErr)
        .mockResolvedValueOnce({ id: 'u1', email: 'test@example.com' });

      const result = await service.user.findUnique({ where: { id: 'u1' } });
      expect(mockCollection.first).toHaveBeenCalledTimes(2);
      expect(result).toEqual({ id: 'u1', email: 'test@example.com' });
    });

    it('should retry count once on transient connection error and return count', async () => {
      const transientErr = { kind: 'sql_connection', transient: true, message: 'read ECONNRESET' };
      mockCollection.aggregate
        .mockRejectedValueOnce(transientErr)
        .mockResolvedValueOnce({ count: 5 });

      const result = await service.user.count();
      expect(mockCollection.aggregate).toHaveBeenCalledTimes(2);
      expect(result).toBe(5);
    });

    it('should NOT retry write operations (create) on transient connection error', async () => {
      const transientErr = { kind: 'sql_connection', transient: true, message: 'read ECONNRESET' };
      mockCollection.create.mockRejectedValueOnce(transientErr);

      await expect(service.user.create({ data: { email: 'write@example.com' } })).rejects.toEqual(
        transientErr,
      );
      expect(mockCollection.create).toHaveBeenCalledTimes(1);
    });

    it('should NOT retry write operations (update) on transient connection error', async () => {
      const transientErr = { kind: 'sql_connection', transient: true, message: 'read ECONNRESET' };
      mockCollection.update.mockRejectedValueOnce(transientErr);

      await expect(
        service.user.update({ where: { id: 'u1' }, data: { email: 'updated@example.com' } }),
      ).rejects.toEqual(transientErr);
      expect(mockCollection.update).toHaveBeenCalledTimes(1);
    });

    it('should NOT retry write operations (delete) on transient connection error', async () => {
      const transientErr = { kind: 'sql_connection', transient: true, message: 'read ECONNRESET' };
      mockCollection.delete.mockRejectedValueOnce(transientErr);

      await expect(service.user.delete({ where: { id: 'u1' } })).rejects.toEqual(transientErr);
      expect(mockCollection.delete).toHaveBeenCalledTimes(1);
    });
  });

  describe('Where Filter & Date Comparison Translation', () => {
    function createEvaluatingCollection(rows: Array<Record<string, any>>) {
      let currentRows = [...rows];
      const simpleWhereCalls: any[] = [];
      const predicateCalls: any[] = [];

      const makeColProxy = (name: string) => ({
        eq: (v: any) => (row: Record<string, any>) => row[name] === v,
        neq: (v: any) => (row: Record<string, any>) => row[name] !== v,
        in: (arr: any[]) => (row: Record<string, any>) => arr.includes(row[name]),
        notIn: (arr: any[]) => (row: Record<string, any>) => !arr.includes(row[name]),
        lt: (v: any) => (row: Record<string, any>) => row[name] < v,
        lte: (v: any) => (row: Record<string, any>) => row[name] <= v,
        gt: (v: any) => (row: Record<string, any>) => row[name] > v,
        gte: (v: any) => (row: Record<string, any>) => row[name] >= v,
        like: (pattern: string) => (row: Record<string, any>) => {
          const regex = new RegExp('^' + pattern.replace(/%/g, '.*') + '$');
          return regex.test(String(row[name] ?? ''));
        },
        ilike: (pattern: string) => (row: Record<string, any>) => {
          const regex = new RegExp('^' + pattern.replace(/%/g, '.*') + '$', 'i');
          return regex.test(String(row[name] ?? ''));
        },
      });

      const col: any = {
        simpleWhereCalls,
        predicateCalls,
        where: jest.fn((arg: any) => {
          if (typeof arg === 'function') {
            const rowRef = new Proxy(
              {},
              {
                get: (_t, prop: string) => makeColProxy(prop),
              },
            );
            const expr = arg(rowRef);
            predicateCalls.push(expr);
            const evalExpr = (e: any, r: Record<string, any>): boolean => {
              if (typeof e === 'function') return e(r);
              if (Array.isArray(e)) return e.every((sub) => evalExpr(sub, r));
              return true;
            };
            currentRows = currentRows.filter((r) => evalExpr(expr, r));
          } else {
            simpleWhereCalls.push(arg);
            currentRows = currentRows.filter((r) =>
              Object.entries(arg).every(([k, v]) => r[k] === v),
            );
          }
          return col;
        }),
        include: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        offset: jest.fn().mockReturnThis(),
        first: jest.fn(async () => currentRows[0] ?? null),
        all: jest.fn(async () => currentRows),
        deleteAndCount: jest.fn(async () => currentRows.length),
      };
      return col;
    }

    it('should translate lt, lte, gt, and gte Date operators without passing operator objects to simpleWhere', async () => {
      const t1 = new Date('2026-12-01T10:00:00.000Z');
      const t2 = new Date('2026-12-01T10:05:00.000Z');
      const t3 = new Date('2026-12-01T10:10:00.000Z');
      const rows = [
        { id: 'r1', expiresAt: t1 },
        { id: 'r2', expiresAt: t2 },
        { id: 'r3', expiresAt: t3 },
      ];

      const setupCollection = () => {
        const col = createEvaluatingCollection(rows);
        jest.spyOn(service, 'getDb').mockResolvedValue({
          orm: { public: { GithubOAuthState: col } },
        });
        return col;
      };

      // lt boundary: strictly before t2 -> only r1
      let col = setupCollection();
      const ltRes = await service.githubOAuthState.findMany({ where: { expiresAt: { lt: t2 } } });
      expect(col.simpleWhereCalls).toEqual([]);
      expect(ltRes.map((r: any) => r.id)).toEqual(['r1']);

      // lte boundary: on or before t2 -> r1, r2
      col = setupCollection();
      const lteRes = await service.githubOAuthState.findMany({ where: { expiresAt: { lte: t2 } } });
      expect(col.simpleWhereCalls).toEqual([]);
      expect(lteRes.map((r: any) => r.id)).toEqual(['r1', 'r2']);

      // gt boundary: strictly after t2 -> only r3
      col = setupCollection();
      const gtRes = await service.githubOAuthState.findMany({ where: { expiresAt: { gt: t2 } } });
      expect(col.simpleWhereCalls).toEqual([]);
      expect(gtRes.map((r: any) => r.id)).toEqual(['r3']);

      // gte boundary: on or after t2 -> r2, r3
      col = setupCollection();
      const gteRes = await service.githubOAuthState.findMany({ where: { expiresAt: { gte: t2 } } });
      expect(col.simpleWhereCalls).toEqual([]);
      expect(gteRes.map((r: any) => r.id)).toEqual(['r2', 'r3']);
    });

    it('should support combined range filters on the same Date field (gte + lt, gt + lte)', async () => {
      const t1 = new Date('2026-12-01T10:00:00.000Z');
      const t2 = new Date('2026-12-01T10:05:00.000Z');
      const t3 = new Date('2026-12-01T10:10:00.000Z');
      const col = createEvaluatingCollection([
        { id: 'r1', expiresAt: t1 },
        { id: 'r2', expiresAt: t2 },
        { id: 'r3', expiresAt: t3 },
      ]);
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { GithubOAuthState: col } },
      });

      const res = await service.githubOAuthState.findMany({
        where: { expiresAt: { gte: t1, lt: t3 } },
      });
      expect(col.simpleWhereCalls).toEqual([]);
      expect(res.map((r: any) => r.id)).toEqual(['r1', 'r2']);
    });

    it('should execute GitHub OAuth expiry cleanup and state consumption queries accurately', async () => {
      const now = new Date('2026-12-01T10:05:00.000Z');
      const expiredAt = new Date('2026-12-01T10:04:59.000Z');
      const exactBoundary = new Date('2026-12-01T10:05:00.000Z');
      const validFuture = new Date('2026-12-01T10:15:00.000Z');

      const oauthRows = [
        { id: 'expired-1', expiresAt: expiredAt },
        { id: 'boundary-1', expiresAt: exactBoundary },
        { id: 'valid-1', expiresAt: validFuture },
      ];

      // beginFlow cleanup: deleteMany({ where: { expiresAt: { lte: now } } })
      const cleanupCol = createEvaluatingCollection(oauthRows);
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { GithubOAuthState: cleanupCol } },
      });
      const cleaned = await service.githubOAuthState.deleteMany({
        where: { expiresAt: { lte: now } },
      });
      expect(cleanupCol.simpleWhereCalls).toEqual([]);
      expect(cleaned).toEqual({ count: 2 });

      // consumeState atomic delete: deleteMany({ where: { id, expiresAt: { gt: now } } })
      const consumeValidCol = createEvaluatingCollection(oauthRows);
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { GithubOAuthState: consumeValidCol } },
      });
      const consumedValid = await service.githubOAuthState.deleteMany({
        where: { id: 'valid-1', expiresAt: { gt: now } },
      });
      expect(consumeValidCol.simpleWhereCalls).toEqual([{ id: 'valid-1' }]);
      expect(consumedValid).toEqual({ count: 1 });

      // consumeState on exact boundary should return count 0 (gt is strict)
      const consumeBoundaryCol = createEvaluatingCollection(oauthRows);
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { GithubOAuthState: consumeBoundaryCol } },
      });
      const consumedBoundary = await service.githubOAuthState.deleteMany({
        where: { id: 'boundary-1', expiresAt: { gt: now } },
      });
      expect(consumedBoundary).toEqual({ count: 0 });
    });

    it('should execute password-reset token expiry queries accurately', async () => {
      const now = new Date('2026-12-01T12:00:00.000Z');
      const expiredToken = new Date('2026-12-01T11:30:00.000Z');
      const activeToken = new Date('2026-12-01T12:30:00.000Z');

      const resetRows = [
        { id: 'prt-1', tokenHash: 'hash-expired', expiresAt: expiredToken },
        { id: 'prt-2', tokenHash: 'hash-active', expiresAt: activeToken },
      ];

      const findActiveCol = createEvaluatingCollection(resetRows);
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { PasswordResetToken: findActiveCol } },
      });
      const active = await service.passwordResetToken.findFirst({
        where: { tokenHash: 'hash-active', expiresAt: { gt: now } },
      });
      expect(findActiveCol.simpleWhereCalls).toEqual([{ tokenHash: 'hash-active' }]);
      expect(active).toEqual({
        id: 'prt-2',
        tokenHash: 'hash-active',
        expiresAt: activeToken,
      });

      const cleanupResetCol = createEvaluatingCollection(resetRows);
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { PasswordResetToken: cleanupResetCol } },
      });
      const deleted = await service.passwordResetToken.deleteMany({
        where: { expiresAt: { lte: now } },
      });
      expect(cleanupResetCol.simpleWhereCalls).toEqual([]);
      expect(deleted).toEqual({ count: 1 });
    });

    it('should preserve equality, equals, in, notIn, not, contains, and ignore undefined operator objects', async () => {
      const rows = [
        { id: 'u1', email: 'Alice@example.com', role: 'ADMIN' },
        { id: 'u2', email: 'bob@example.com', role: 'USER' },
        { id: 'u3', email: 'carol@test.org', role: 'USER' },
      ];
      const col = createEvaluatingCollection(rows);
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { User: col } },
      });

      const res = await service.user.findMany({
        where: {
          role: { equals: 'USER' },
          id: { notIn: ['u3'] },
          email: { contains: 'EXAMPLE.COM', mode: 'insensitive' },
        },
      });
      expect(col.simpleWhereCalls).toEqual([]);
      expect(res.map((r: any) => r.id)).toEqual(['u2']);

      const notCol = createEvaluatingCollection(rows);
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { User: notCol } },
      });
      const notRes = await service.user.findMany({
        where: {
          role: { not: 'ADMIN' },
          id: { in: ['u1', 'u2'] },
          email: { gt: undefined },
        },
      });
      expect(notCol.simpleWhereCalls).toEqual([]);
      expect(notRes.map((r: any) => r.id)).toEqual(['u2']);
    });
  });

  describe('select with nested relation selections', () => {
    function createProjectionMockCollection(rows: any[], tracker: any = {}) {
      const state: {
        selectedFields?: string[];
        includes: Array<{ relation: string; branchCalls: any }>;
        where?: any;
        order?: any;
        offset?: number;
        limit?: number;
      } = {
        includes: [],
      };
      tracker.selectedFields = undefined;
      tracker.includes = state.includes;

      const buildBranch = (relationName: string) => {
        const branchLog: any = {
          relation: relationName,
          selectedFields: undefined,
          limit: undefined,
          nested: [],
        };
        const branch: any = {
          select: (...fields: string[]) => {
            branchLog.selectedFields = fields;
            return branch;
          },
          include: (nestedRel: string, refine?: (b: any) => any) => {
            const nested = buildBranch(nestedRel);
            if (refine) refine(nested.api);
            branchLog.nested.push(nested.log);
            return branch;
          },
          where: () => branch,
          orderBy: () => branch,
          limit: (n: number) => {
            branchLog.limit = n;
            return branch;
          },
        };
        return { api: branch, log: branchLog };
      };

      const col: any = {
        where: (arg: any) => {
          state.where = arg;
          return col;
        },
        select: (...fields: string[]) => {
          state.selectedFields = fields;
          tracker.selectedFields = fields;
          return col;
        },
        include: (rel: string, refine?: (b: any) => any) => {
          const branch = buildBranch(rel);
          if (refine) refine(branch.api);
          state.includes.push(branch.log);
          return col;
        },
        orderBy: (arg: any) => {
          state.order = arg;
          return col;
        },
        offset: (n: number) => {
          state.offset = n;
          return col;
        },
        limit: (n: number) => {
          state.limit = n;
          return col;
        },
        first: async () => {
          let filtered = rows;
          if (state.where && typeof state.where === 'object') {
            filtered = rows.filter((r) =>
              Object.entries(state.where).every(([k, v]) => r[k] === v),
            );
          }
          return filtered[0] ?? null;
        },
        all: async () => {
          let result = [...rows];
          if (state.offset !== undefined) result = result.slice(state.offset);
          if (state.limit !== undefined) result = result.slice(0, state.limit);
          return result;
        },
      };
      return col;
    }

    it('supports findUnique with scalar select and nested relation select + take', async () => {
      const tracker: any = {};
      const col = createProjectionMockCollection(
        [
          {
            id: 'u1',
            name: 'Alice',
            email: 'alice@example.com',
            role: 'USER',
            tokenVersion: 2,
            password: 'secret-password-hash',
            githubAccounts: [
              { id: 'ga1', provider: 'GITHUB', providerAccountId: '12345', userId: 'u1' },
            ],
          },
        ],
        tracker,
      );
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { User: col } },
      });

      const user = await service.user.findUnique({
        where: { id: 'u1' },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          tokenVersion: true,
          githubAccounts: {
            select: { id: true },
            take: 1,
          },
        },
      });

      expect(tracker.selectedFields).toEqual([
        'id',
        'name',
        'email',
        'role',
        'tokenVersion',
      ]);
      expect(tracker.includes).toEqual([
        {
          relation: 'githubAccounts',
          selectedFields: ['id'],
          limit: 1,
          nested: [],
        },
      ]);
      expect(user).toEqual({
        id: 'u1',
        name: 'Alice',
        email: 'alice@example.com',
        role: 'USER',
        tokenVersion: 2,
        githubAccounts: [{ id: 'ga1' }],
      });

      const missing = await service.user.findUnique({
        where: { id: 'missing' },
        select: { id: true, githubAccounts: { select: { id: true }, take: 1 } },
      });
      expect(missing).toBeNull();
    });

    it('supports findMany with nested relation selects, join-table projections, pagination, and preserves include', async () => {
      const resourceTracker: any = {};
      const resourceCol = createProjectionMockCollection(
        [
          {
            id: 'r1',
            title: 'Docs',
            url: 'https://example.com',
            description: 'Desc',
            type: 'DOCS',
            logoUrl: null,
            previewImageUrl: null,
            status: 'APPROVED',
            category: { id: 'c1', name: 'Backend', slug: 'backend' },
            tags: [
              {
                id: 'r1_t1',
                resourceId: 'r1',
                tagId: 't1',
                tag: { id: 't1', name: 'TypeScript', slug: 'typescript' },
              },
            ],
            submittedBy: {
              id: 'u1',
              name: 'Alice',
              email: 'alice@example.com',
              role: 'USER',
              password: 'hashed-password',
              tokenVersion: 4,
            },
          },
        ],
        resourceTracker,
      );
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { Resource: resourceCol } },
      });

      const list = await service.resource.findMany({
        select: {
          id: true,
          title: true,
          url: true,
          description: true,
          type: true,
          logoUrl: true,
          previewImageUrl: true,
          category: {
            select: { id: true, name: true },
          },
          tags: {
            select: {
              tag: {
                select: { name: true },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: 0,
        take: 10,
      });

      expect(resourceTracker.selectedFields).toEqual([
        'id',
        'title',
        'url',
        'description',
        'type',
        'logoUrl',
        'previewImageUrl',
      ]);
      expect(resourceTracker.includes).toEqual([
        {
          relation: 'category',
          selectedFields: ['id', 'name'],
          limit: undefined,
          nested: [],
        },
        {
          relation: 'tags',
          selectedFields: undefined,
          limit: undefined,
          nested: [
            {
              relation: 'tag',
              selectedFields: ['name'],
              limit: undefined,
              nested: [],
            },
          ],
        },
      ]);
      expect(list).toEqual([
        {
          id: 'r1',
          title: 'Docs',
          url: 'https://example.com',
          description: 'Desc',
          type: 'DOCS',
          logoUrl: null,
          previewImageUrl: null,
          category: { id: 'c1', name: 'Backend' },
          tags: [{ tag: { name: 'TypeScript' } }],
        },
      ]);

      const includedList = await service.resource.findMany({
        include: {
          category: true,
          submittedBy: {
            select: { id: true, name: true, email: true, role: true },
          },
        },
      });
      expect(includedList[0].status).toBe('APPROVED');
      expect(includedList[0].submittedBy).toEqual({
        id: 'u1',
        name: 'Alice',
        email: 'alice@example.com',
        role: 'USER',
      });
    });

    it('supports findFirst with scalar-only select without breaking existing queries', async () => {
      const tracker: any = {};
      const col = createProjectionMockCollection(
        [{ id: 'u1', email: 'a@b.com', password: 'secret' }],
        tracker,
      );
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { User: col } },
      });

      const found = await service.user.findFirst({
        where: { id: 'u1' },
        select: { id: true },
      });

      expect(tracker.selectedFields).toEqual(['id']);
      expect(found).toEqual({ id: 'u1' });
    });
  });

  describe('nested githubAccounts.create, tags writes, and rollback safety', () => {
    it('creates user and nested githubAccount atomically inside transaction', async () => {
      const users: any[] = [];
      const githubAccounts: any[] = [];
      const txMock = {
        orm: {
          public: {
            User: {
              create: jest.fn(async (data: any) => {
                const row = { id: 'u_new', ...data };
                users.push(row);
                return row;
              }),
            },
            GithubAccount: {
              create: jest.fn(async (data: any) => {
                const row = { id: 'ga_new', ...data };
                githubAccounts.push(row);
                return row;
              }),
            },
          },
        },
      };

      const transactionMock = jest.fn(async (cb: (tx: any) => Promise<any>) => cb(txMock));
      jest.spyOn(service, 'getDb').mockResolvedValue({
        transaction: transactionMock,
        orm: txMock.orm,
      });

      const created = await service.user.create({
        data: {
          name: 'GitHub User',
          email: 'gh@example.com',
          password: null,
          role: 'USER',
          githubAccounts: {
            create: {
              provider: 'GITHUB',
              providerAccountId: '998877',
            },
          },
        },
      });

      expect(transactionMock).toHaveBeenCalledTimes(1);
      expect(txMock.orm.public.User.create).toHaveBeenCalledWith({
        name: 'GitHub User',
        email: 'gh@example.com',
        password: null,
        role: 'USER',
      });
      expect(txMock.orm.public.GithubAccount.create).toHaveBeenCalledWith({
        provider: 'GITHUB',
        providerAccountId: '998877',
        userId: 'u_new',
      });
      expect(users).toHaveLength(1);
      expect(githubAccounts).toHaveLength(1);
      expect(created.id).toBe('u_new');
    });

    it('rolls back user creation in transaction and maps unique violation to P2002', async () => {
      let persistedUsers: any[] = [];
      const dbMock = {
        transaction: async (cb: (tx: any) => Promise<any>) => {
          const stagedUsers = [...persistedUsers];
          const tx = {
            orm: {
              public: {
                User: {
                  create: async (data: any) => {
                    const row = { id: 'u_rolled_back', ...data };
                    stagedUsers.push(row);
                    return row;
                  },
                },
                GithubAccount: {
                  create: async () => {
                    throw Object.assign(new Error('duplicate key value'), {
                      code: '23505',
                    });
                  },
                },
              },
            },
          };
          const result = await cb(tx);
          persistedUsers = stagedUsers;
          return result;
        },
        orm: { public: {} },
      };

      jest.spyOn(service, 'getDb').mockResolvedValue(dbMock);

      await expect(
        service.user.create({
          data: {
            name: 'GH User',
            email: 'gh2@example.com',
            githubAccounts: {
              create: {
                provider: 'GITHUB',
                providerAccountId: 'dup-id',
              },
            },
          },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });

      expect(persistedUsers).toHaveLength(0);
    });

    it('cleans up parent record on post-op failure when client has no transaction wrapper', async () => {
      const deletedIds: string[] = [];
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: {
          public: {
            User: {
              create: async (data: any) => ({ id: 'u_cleanup', ...data }),
              where: ({ id }: { id: string }) => ({
                delete: async () => {
                  deletedIds.push(id);
                  return { id };
                },
              }),
            },
            GithubAccount: {
              create: async () => {
                throw new Error('GithubAccount write failure');
              },
            },
          },
        },
      });

      await expect(
        service.user.create({
          data: {
            name: 'Fallback Cleanup',
            email: 'cleanup@example.com',
            githubAccounts: {
              create: {
                provider: 'GITHUB',
                providerAccountId: 'fail-id',
              },
            },
          },
        }),
      ).rejects.toThrow('GithubAccount write failure');

      expect(deletedIds).toEqual(['u_cleanup']);
    });

    it('preserves existing tags.create behavior on resource.create', async () => {
      const createAllMock = jest.fn(async (rows: any[]) => rows);
      const resourceCreateMock = jest.fn(async (data: any) => ({
        id: 'res_1',
        ...data,
      }));
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: {
          public: {
            Resource: {
              include: () => ({ create: resourceCreateMock }),
              create: resourceCreateMock,
            },
            ResourceTag: {
              createAll: createAllMock,
            },
          },
        },
      });

      await service.resource.create({
        data: {
          title: 'Resource',
          category: { connect: { id: 'cat_1' } },
          submittedBy: { connect: { id: 'u_1' } },
          tags: {
            create: [
              { tag: { connect: { id: 't1' } } },
              { tag: { connect: { id: 't2' } } },
            ],
          },
        },
      });

      expect(resourceCreateMock).toHaveBeenCalledWith({
        title: 'Resource',
        categoryId: 'cat_1',
        submittedById: 'u_1',
      });
      expect(createAllMock).toHaveBeenCalledWith([
        { resourceId: 'res_1', tagId: 't1' },
        { resourceId: 'res_1', tagId: 't2' },
      ]);
    });
  });

  describe('mutation operators (tokenVersion.increment, disconnect, tags replace)', () => {
    it('applies tokenVersion increment atomically in update and throws P2025 when missing', async () => {
      let storedUsers = [
        { id: 'u1', email: 'a@b.com', tokenVersion: 2, name: 'Before' },
      ];
      let forUpdateCalled = false;
      const updatePayloads: any[] = [];

      const makeUserCollection = () => {
        let filter: Record<string, any> = {};
        const col: any = {
          where: (w: Record<string, any>) => {
            filter = { ...filter, ...w };
            return col;
          },
          forUpdate: () => {
            forUpdateCalled = true;
            return col;
          },
          first: async () =>
            storedUsers.find((u) =>
              Object.entries(filter).every(([k, v]) => (u as any)[k] === v),
            ) ?? null,
          update: async (payload: any) => {
            updatePayloads.push(payload);
            const idx = storedUsers.findIndex((u) =>
              Object.entries(filter).every(([k, v]) => (u as any)[k] === v),
            );
            if (idx === -1) return null;
            storedUsers[idx] = { ...storedUsers[idx], ...payload };
            return storedUsers[idx];
          },
        };
        return col;
      };

      jest.spyOn(service, 'getDb').mockResolvedValue({
        transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({ orm: { public: { User: makeUserCollection() } } }),
        orm: { public: { User: makeUserCollection() } },
      });

      const updated = await service.user.update({
        where: { id: 'u1' },
        data: {
          name: 'After',
          tokenVersion: { increment: 1 },
        },
      });

      expect(forUpdateCalled).toBe(true);
      expect(updatePayloads).toEqual([{ name: 'After', tokenVersion: 3 }]);
      expect(updated.tokenVersion).toBe(3);
      expect(updated.name).toBe('After');

      await expect(
        service.user.update({
          where: { id: 'missing-user' },
          data: { tokenVersion: { increment: 1 } },
        }),
      ).rejects.toMatchObject({ code: 'P2025' });
    });

    it('supports numeric operators in updateMany across matching rows', async () => {
      const storedUsers = [
        { id: 'u1', role: 'USER', tokenVersion: 1 },
        { id: 'u2', role: 'USER', tokenVersion: 5 },
        { id: 'u3', role: 'ADMIN', tokenVersion: 9 },
      ];

      const makeUserCollection = () => {
        let filter: Record<string, any> = {};
        const col: any = {
          where: (w: Record<string, any>) => {
            filter = { ...filter, ...w };
            return col;
          },
          forUpdate: () => col,
          all: async () =>
            storedUsers.filter((u) =>
              Object.entries(filter).every(([k, v]) => (u as any)[k] === v),
            ),
          update: async (payload: any) => {
            const idx = storedUsers.findIndex((u) =>
              Object.entries(filter).every(([k, v]) => (u as any)[k] === v),
            );
            if (idx === -1) return null;
            storedUsers[idx] = { ...storedUsers[idx], ...payload };
            return storedUsers[idx];
          },
        };
        return col;
      };

      jest.spyOn(service, 'getDb').mockResolvedValue({
        transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({ orm: { public: { User: makeUserCollection() } } }),
        orm: { public: { User: makeUserCollection() } },
      });

      const res = await service.user.updateMany({
        where: { role: 'USER' },
        data: { tokenVersion: { increment: 2 } },
      });

      expect(res).toEqual({ count: 2 });
      expect(storedUsers.map((u) => u.tokenVersion)).toEqual([3, 7, 9]);
    });

    it('supports category disconnect and tags deleteMany + create in resource.update', async () => {
      const resourceUpdates: any[] = [];
      const deleteWhereCalls: any[] = [];
      const createdTags: any[] = [];

      const resourceCol = {
        where: () => ({
          update: async (payload: any) => {
            resourceUpdates.push(payload);
            return { id: 'res_1', ...payload };
          },
        }),
      };
      const resourceTagCol = {
        where: (w: any) => {
          deleteWhereCalls.push(w);
          return {
            deleteAndCount: async () => 1,
          };
        },
        createAll: async (rows: any[]) => {
          createdTags.push(...rows);
          return rows;
        },
      };

      jest.spyOn(service, 'getDb').mockResolvedValue({
        transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({
            orm: {
              public: {
                Resource: resourceCol,
                ResourceTag: resourceTagCol,
              },
            },
          }),
        orm: {
          public: {
            Resource: resourceCol,
            ResourceTag: resourceTagCol,
          },
        },
      });

      const updated = await service.resource.update({
        where: { id: 'res_1' },
        data: {
          title: 'Updated Title',
          category: { disconnect: true },
          tags: {
            deleteMany: {},
            create: [{ tag: { connect: { id: 't_new' } } }],
          },
        },
      });

      expect(resourceUpdates).toEqual([
        { title: 'Updated Title', categoryId: null },
      ]);
      expect(deleteWhereCalls).toEqual([{ resourceId: 'res_1' }]);
      expect(createdTags).toEqual([
        { resourceId: 'res_1', tagId: 't_new' },
      ]);
      expect(updated.categoryId).toBeNull();
    });
  });

  describe('Prisma 8 contract alignment, _count, upsert, combined projections, and composite updateMany', () => {
    it('ensures ResourceTag.createAll fields match contract.json without id', async () => {
      const contractJson = require('./contract.json');
      const resourceTagFields = Object.keys(
        contractJson.domain.namespaces.public.models.ResourceTag.fields,
      );
      expect(resourceTagFields).toEqual(['resourceId', 'tagId']);
      expect(resourceTagFields).not.toContain('id');
    });

    it('supports _count in Collection include, select, and combined resources + _count', async () => {
      const includeCalls: any[] = [];
      const combineCalls: any[] = [];
      const rows = [
        {
          id: 'col_1',
          name: 'Favorites',
          slug: 'favorites',
          description: null,
          userId: 'u1',
          resources: 4,
        },
      ];

      const makeCol = (sourceRows: any[]) => {
        let selected: string[] | undefined;
        const col: any = {
          select: (...fields: string[]) => {
            selected = fields;
            return col;
          },
          include: (rel: string, refine?: (branch: any) => any) => {
            let result: any;
            if (refine) {
              const branch: any = {
                select: (...f: string[]) => {
                  branch.__selected = f;
                  return branch;
                },
                where: () => branch,
                orderBy: () => branch,
                limit: () => branch,
                count: () => ({ __count: true }),
                combine: (spec: any) => {
                  combineCalls.push({ rel, specKeys: Object.keys(spec) });
                  return { __combined: spec };
                },
              };
              result = refine(branch);
            }
            includeCalls.push({ rel, selected, result });
            return col;
          },
          orderBy: () => col,
          all: async () => sourceRows,
          first: async () => sourceRows[0] ?? null,
        };
        return col;
      };

      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { Collection: makeCol(rows) } },
      });

      const found = await service.collection.findMany({
        where: {},
        include: {
          _count: {
            select: { resources: true },
          },
        },
      });

      expect(includeCalls[0].rel).toBe('resources');
      expect(includeCalls[0].result).toEqual({ __count: true });
      expect(found).toEqual([
        {
          id: 'col_1',
          name: 'Favorites',
          slug: 'favorites',
          description: null,
          userId: 'u1',
          _count: { resources: 4 },
        },
      ]);

      const selectedRes = await service.collection.findFirst({
        where: {},
        select: {
          id: true,
          name: true,
          _count: { select: { resources: true } },
        },
      });
      expect(selectedRes).toEqual({
        id: 'col_1',
        name: 'Favorites',
        _count: { resources: 4 },
      });

      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: {
          public: {
            Collection: makeCol([
              {
                id: 'col_1',
                name: 'Favorites',
                resources: {
                  rows: [{ resourceId: 'r1', collectionId: 'col_1' }],
                  count: 1,
                },
              },
            ]),
          },
        },
      });

      const combined = await service.collection.findMany({
        include: {
          resources: { select: { resourceId: true } },
          _count: { select: { resources: true } },
        },
      });

      expect(combineCalls).toEqual([{ rel: 'resources', specKeys: ['rows', 'count'] }]);
      expect(combined).toEqual([
        {
          id: 'col_1',
          name: 'Favorites',
          resources: [{ resourceId: 'r1' }],
          _count: { resources: 1 },
        },
      ]);
    });

    it('honors args.where across repeated AccountDeletionRequest upserts by userId', async () => {
      const store: any[] = [];
      let forUpdateCount = 0;

      const makeAdrCollection = () => {
        let filter: Record<string, any> = {};
        const col: any = {
          where: (w: Record<string, any>) => {
            filter = { ...filter, ...w };
            return col;
          },
          select: () => col,
          forUpdate: () => {
            forUpdateCount++;
            return col;
          },
          first: async () =>
            store.find((r) =>
              Object.entries(filter).every(([k, v]) => r[k] === v),
            ) ?? null,
          create: async (data: any) => {
            if (store.some((r) => r.userId === data.userId)) {
              throw Object.assign(new Error('duplicate key value'), {
                code: '23505',
              });
            }
            const row = {
              id: `adr_${store.length + 1}`,
              status: 'PENDING',
              requestedAt: new Date('2026-12-03T10:00:00Z'),
              reviewedAt: null,
              ...data,
            };
            store.push(row);
            return row;
          },
          update: async (data: any) => {
            const idx = store.findIndex((r) =>
              Object.entries(filter).every(([k, v]) => r[k] === v),
            );
            if (idx === -1) return null;
            store[idx] = { ...store[idx], ...data };
            return store[idx];
          },
        };
        return col;
      };

      jest.spyOn(service, 'getDb').mockResolvedValue({
        transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({ orm: { public: { AccountDeletionRequest: makeAdrCollection() } } }),
        orm: { public: { AccountDeletionRequest: makeAdrCollection() } },
      });

      const first = await service.accountDeletionRequest.upsert({
        where: { userId: 'user_1' },
        update: {},
        create: { userId: 'user_1' },
        select: { status: true, requestedAt: true },
      });

      expect(first).toEqual({
        status: 'PENDING',
        requestedAt: new Date('2026-12-03T10:00:00Z'),
      });
      expect(store).toHaveLength(1);

      const second = await service.accountDeletionRequest.upsert({
        where: { userId: 'user_1' },
        update: {},
        create: { userId: 'user_1' },
        select: { status: true, requestedAt: true },
      });

      expect(second).toEqual({
        status: 'PENDING',
        requestedAt: new Date('2026-12-03T10:00:00Z'),
      });
      expect(store).toHaveLength(1);
      expect(forUpdateCount).toBe(2);
    });

    it('supports mutation operators and post-ops in upsert and recovers from concurrent 23505', async () => {
      const storedUsers: any[] = [];
      let injectedRace = false;

      const makeUserCol = () => {
        let filter: Record<string, any> = {};
        const col: any = {
          where: (w: Record<string, any>) => {
            filter = { ...filter, ...w };
            return col;
          },
          forUpdate: () => col,
          first: async () =>
            storedUsers.find((u) =>
              Object.entries(filter).every(([k, v]) => u[k] === v),
            ) ?? null,
          create: async (data: any) => {
            if (!injectedRace) {
              injectedRace = true;
              storedUsers.push({ id: 'u_race', email: data.email, tokenVersion: 5 });
              throw Object.assign(new Error('unique constraint'), { code: '23505' });
            }
            const row = { id: 'u_new', ...data };
            storedUsers.push(row);
            return row;
          },
          update: async (data: any) => {
            const idx = storedUsers.findIndex((u) =>
              Object.entries(filter).every(([k, v]) => u[k] === v),
            );
            if (idx === -1) return null;
            storedUsers[idx] = { ...storedUsers[idx], ...data };
            return storedUsers[idx];
          },
        };
        return col;
      };

      jest.spyOn(service, 'getDb').mockResolvedValue({
        transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({ orm: { public: { User: makeUserCol() } } }),
        orm: { public: { User: makeUserCol() } },
      });

      const res = await service.user.upsert({
        where: { email: 'race@example.com' },
        create: { email: 'race@example.com', tokenVersion: 0 },
        update: { tokenVersion: { increment: 1 } },
      });

      expect(res).toEqual({
        id: 'u_race',
        email: 'race@example.com',
        tokenVersion: 6,
      });
      expect(storedUsers).toHaveLength(1);
    });

    it('preserves both select and include on combined nested relation branches', async () => {
      const resourceCol: any = {
        select: () => resourceCol,
        include: (_rel: string, refine?: (b: any) => any) => {
          if (refine) {
            const b: any = {
              select: () => b,
              include: (_n: string, r2?: (nb: any) => any) => {
                if (r2) {
                  const nb: any = { select: () => nb };
                  r2(nb);
                }
                return b;
              },
            };
            refine(b);
          }
          return resourceCol;
        },
        all: async () => [
          {
            id: 'r1',
            title: 'Docs',
            tags: [
              {
                resourceId: 'r1',
                tagId: 't1',
                extraField: 'drop-me',
                tag: { id: 't1', name: 'NestJS', slug: 'nestjs' },
              },
            ],
          },
        ],
      };

      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: { public: { Resource: resourceCol } },
      });

      const results = await service.resource.findMany({
        select: {
          id: true,
          tags: {
            select: { resourceId: true },
            include: {
              tag: {
                select: { name: true },
              },
            },
          },
        },
      });

      expect(results).toEqual([
        {
          id: 'r1',
          tags: [
            {
              resourceId: 'r1',
              tag: { name: 'NestJS' },
            },
          ],
        },
      ]);
    });

    it('updates composite-key models per row in updateMany without reapplying to all rows', async () => {
      const rows = [
        { collectionId: 'c1', resourceId: 'r1', sortOrder: 1 },
        { collectionId: 'c1', resourceId: 'r2', sortOrder: 10 },
      ];
      const updateWhereCalls: any[] = [];

      const makeCol = () => {
        let filter: Record<string, any> = {};
        const col: any = {
          where: (w: Record<string, any>) => {
            filter = { ...filter, ...w };
            return col;
          },
          forUpdate: () => col,
          all: async () =>
            rows.filter((r) =>
              Object.entries(filter).every(([k, v]) => (r as any)[k] === v),
            ),
          update: async (payload: any) => {
            updateWhereCalls.push({ where: { ...filter }, payload });
            const idx = rows.findIndex((r) =>
              Object.entries(filter).every(([k, v]) => (r as any)[k] === v),
            );
            if (idx === -1) return null;
            rows[idx] = { ...rows[idx], ...payload };
            return rows[idx];
          },
        };
        return col;
      };

      jest.spyOn(service, 'getDb').mockResolvedValue({
        transaction: async (cb: (tx: any) => Promise<any>) =>
          cb({ orm: { public: { CollectionResource: makeCol() } } }),
        orm: { public: { CollectionResource: makeCol() } },
      });

      const result = await service.collectionResource.updateMany({
        where: { collectionId: 'c1' },
        data: { sortOrder: { increment: 5 } },
      });

      expect(result).toEqual({ count: 2 });
      expect(updateWhereCalls).toEqual([
        { where: { collectionId: 'c1', resourceId: 'r1' }, payload: { sortOrder: 6 } },
        { where: { collectionId: 'c1', resourceId: 'r2' }, payload: { sortOrder: 15 } },
      ]);
      expect(rows.map((r) => r.sortOrder)).toEqual([6, 15]);
    });
  });

  describe('P2002 unique constraint metadata mapping', () => {
    it('forwards PostgreSQL detail columns and constraint name into P2002 meta.target for duplicate resource URL', async () => {
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: {
          public: {
            Resource: {
              create: async () => {
                throw Object.assign(
                  new Error('duplicate key value violates unique constraint "Resource_url_key"'),
                  {
                    kind: 'sql_query',
                    sqlState: '23505',
                    constraint: 'Resource_url_key',
                    detail: 'Key (url)=(https://example.com/resource) already exists.',
                  },
                );
              },
            },
          },
        },
      });

      await expect(
        service.resource.create({
          data: {
            title: 'Example',
            slug: 'example',
            url: 'https://example.com/resource',
          },
        }),
      ).rejects.toMatchObject({
        name: 'PrismaClientKnownRequestError',
        code: 'P2002',
        meta: {
          target: ['url', 'Resource_url_key'],
        },
      });
    });

    it('forwards constraint name into P2002 meta.target for duplicate resource slug when detail is absent', async () => {
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: {
          public: {
            Resource: {
              create: async () => {
                throw Object.assign(
                  new Error('duplicate key value violates unique constraint "Resource_slug_key"'),
                  {
                    sqlState: '23505',
                    constraint: 'Resource_slug_key',
                  },
                );
              },
            },
          },
        },
      });

      await expect(
        service.resource.create({
          data: {
            title: 'Example',
            slug: 'example',
            url: 'https://example.com/new-url',
          },
        }),
      ).rejects.toMatchObject({
        name: 'PrismaClientKnownRequestError',
        code: 'P2002',
        meta: {
          target: ['Resource_slug_key'],
        },
      });
    });

    it('extracts quoted composite columns and constraint from nested cause error', async () => {
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: {
          public: {
            Collection: {
              create: async () => {
                throw {
                  message: 'Query failed',
                  cause: {
                    code: '23505',
                    constraint: 'Collection_userId_slug_key',
                    detail: 'Key ("userId", "slug")=(u1, my-list) already exists.',
                  },
                };
              },
            },
          },
        },
      });

      await expect(
        service.collection.create({
          data: {
            userId: 'u1',
            name: 'My List',
            slug: 'my-list',
          },
        }),
      ).rejects.toMatchObject({
        code: 'P2002',
        meta: {
          target: ['userId', 'slug', 'Collection_userId_slug_key'],
        },
      });
    });

    it('preserves existing error.meta.target string and array pass-through on P2002', async () => {
      const getDbSpy = jest.spyOn(service, 'getDb');

      getDbSpy.mockResolvedValue({
        orm: {
          public: {
            Resource: {
              create: async () => {
                throw Object.assign(new Error('duplicate key value'), {
                  code: '23505',
                  meta: { target: '  Resource_url_key  ' },
                });
              },
            },
          },
        },
      });

      await expect(
        service.resource.create({
          data: { title: 'Example', slug: 'example', url: 'https://example.com/a' },
        }),
      ).rejects.toMatchObject({
        code: 'P2002',
        meta: { target: 'Resource_url_key' },
      });

      getDbSpy.mockResolvedValue({
        orm: {
          public: {
            Resource: {
              create: async () => {
                throw Object.assign(new Error('duplicate key value'), {
                  code: '23505',
                  meta: { target: ['  slug  ', '   '] },
                });
              },
            },
          },
        },
      });

      await expect(
        service.resource.create({
          data: { title: 'Example', slug: 'example', url: 'https://example.com/b' },
        }),
      ).rejects.toMatchObject({
        code: 'P2002',
        meta: { target: ['slug'] },
      });
    });

    it('extracts column-only PostgreSQL unique errors from error or cause', async () => {
      const getDbSpy = jest.spyOn(service, 'getDb');

      getDbSpy.mockResolvedValue({
        orm: {
          public: {
            Resource: {
              create: async () => {
                throw Object.assign(new Error('duplicate key value'), {
                  sqlState: '23505',
                  column: 'url',
                });
              },
            },
          },
        },
      });

      await expect(
        service.resource.create({
          data: { title: 'Example', slug: 'example', url: 'https://example.com/col' },
        }),
      ).rejects.toMatchObject({
        code: 'P2002',
        meta: { target: ['url'] },
      });

      getDbSpy.mockResolvedValue({
        orm: {
          public: {
            Resource: {
              create: async () => {
                throw {
                  message: 'Query failed',
                  cause: {
                    code: '23505',
                    column: '"slug"',
                  },
                };
              },
            },
          },
        },
      });

      await expect(
        service.resource.create({
          data: { title: 'Example', slug: 'example', url: 'https://example.com/cause-col' },
        }),
      ).rejects.toMatchObject({
        code: 'P2002',
        meta: { target: ['slug'] },
      });
    });

    it('falls back to parsing constraint name from top-level or nested error message', async () => {
      const getDbSpy = jest.spyOn(service, 'getDb');

      getDbSpy.mockResolvedValue({
        orm: {
          public: {
            Resource: {
              create: async () => {
                throw new Error(
                  'duplicate key value violates unique constraint "Resource_url_key"',
                );
              },
            },
          },
        },
      });

      await expect(
        service.resource.create({
          data: { title: 'Example', slug: 'example', url: 'https://example.com/msg' },
        }),
      ).rejects.toMatchObject({
        code: 'P2002',
        meta: { target: ['Resource_url_key'] },
      });

      getDbSpy.mockResolvedValue({
        orm: {
          public: {
            Resource: {
              create: async () => {
                throw {
                  message: 'Query execution failed',
                  cause: {
                    code: '23505',
                    message:
                      'duplicate key value violates unique constraint "Resource_slug_key"',
                  },
                };
              },
            },
          },
        },
      });

      await expect(
        service.resource.create({
          data: { title: 'Example', slug: 'example', url: 'https://example.com/cause-msg' },
        }),
      ).rejects.toMatchObject({
        code: 'P2002',
        meta: { target: ['Resource_slug_key'] },
      });
    });

    it('preserves P2002 error without meta when unique violation has no target metadata', async () => {
      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: {
          public: {
            Resource: {
              create: async () => {
                throw Object.assign(new Error('duplicate key value'), {
                  code: '23505',
                });
              },
            },
          },
        },
      });

      let caught: any;
      try {
        await service.resource.create({
          data: {
            title: 'Example',
            slug: 'example',
            url: 'https://example.com/generic',
          },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
      expect(caught.code).toBe('P2002');
      expect(caught.meta).toBeUndefined();
    });

    it('preserves existing P2003 and P2025 error mapping', async () => {
      const resourceCol: any = {
        where: () => resourceCol,
        select: () => resourceCol,
        all: async () => [{ id: 'missing-id' }],
        first: async () => ({ id: 'missing-id' }),
        create: async () => {
          throw Object.assign(new Error('violates foreign key constraint'), {
            sqlState: '23503',
          });
        },
        update: async () => {
          throw Object.assign(new Error('Record to update not found'), {
            code: 'P2025',
          });
        },
      };

      jest.spyOn(service, 'getDb').mockResolvedValue({
        orm: {
          public: {
            Resource: resourceCol,
          },
        },
      });

      await expect(
        service.resource.create({
          data: { title: 'FK Fail', slug: 'fk-fail', url: 'https://example.com/fk' },
        }),
      ).rejects.toMatchObject({ code: 'P2003' });

      await expect(
        service.resource.update({
          where: { id: 'missing-id' },
          data: { title: 'Updated' },
        }),
      ).rejects.toMatchObject({ code: 'P2025' });
    });

    it('maps PostgreSQL URL, slug, and generic unique conflicts cleanly through ResourcesService.create', async () => {
      const resourcesService = new ResourcesService(service as any);

      const makeResourceCol = (createError: any) => {
        const col: any = {
          where: () => col,
          limit: () => col,
          select: () => col,
          include: () => col,
          first: async () => null,
          all: async () => [],
          create: async () => {
            throw createError;
          },
        };
        return col;
      };

      const getDbSpy = jest.spyOn(service, 'getDb');

      getDbSpy.mockResolvedValue({
        orm: {
          public: {
            Resource: makeResourceCol(
              Object.assign(
                new Error('duplicate key value violates unique constraint "Resource_url_key"'),
                {
                  sqlState: '23505',
                  constraint: 'Resource_url_key',
                  detail: 'Key (url)=(https://example.com/dup-url) already exists.',
                },
              ),
            ),
          },
        },
      });
      await expect(
        resourcesService.create(
          {
            title: 'Dup URL',
            url: 'https://example.com/dup-url',
            type: 'DOCUMENTATION',
          },
          'user-1',
        ),
      ).rejects.toThrow('A resource with this URL already exists.');

      getDbSpy.mockResolvedValue({
        orm: {
          public: {
            Resource: makeResourceCol(
              Object.assign(
                new Error('duplicate key value violates unique constraint "Resource_slug_key"'),
                {
                  sqlState: '23505',
                  constraint: 'Resource_slug_key',
                  detail: 'Key (slug)=(dup-title) already exists.',
                },
              ),
            ),
          },
        },
      });
      await expect(
        resourcesService.create(
          {
            title: 'Dup Title',
            url: 'https://example.com/unique-url',
            type: 'DOCUMENTATION',
          },
          'user-1',
        ),
      ).rejects.toThrow('A resource with this title already exists.');

      getDbSpy.mockResolvedValue({
        orm: {
          public: {
            Resource: makeResourceCol(
              Object.assign(new Error('duplicate key value'), {
                sqlState: '23505',
              }),
            ),
          },
        },
      });
      await expect(
        resourcesService.create(
          {
            title: 'Generic Unique',
            url: 'https://example.com/another-unique',
            type: 'DOCUMENTATION',
          },
          'user-1',
        ),
      ).rejects.toThrow(
        'A resource could not be created because a unique value already exists.',
      );
    });
  });
});
