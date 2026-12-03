import { Test, TestingModule } from '@nestjs/testing';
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
});
