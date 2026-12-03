import 'dotenv/config';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { getPrisma8Client } from './db.js';

function unpackWhere(where: any): any {
  if (!where || typeof where !== 'object') return where;
  const result: any = {};
  for (const [key, val] of Object.entries(where)) {
    if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
      const innerKeys = Object.keys(val);
      if (key.includes('_') && innerKeys.length > 0 && innerKeys.every((k) => key.includes(k))) {
        Object.assign(result, unpackWhere(val));
        continue;
      }
    }
    result[key] = val;
  }
  return result;
}

const FILTER_OPERATOR_KEYS = new Set([
  'contains',
  'startsWith',
  'endsWith',
  'in',
  'notIn',
  'equals',
  'not',
  'lt',
  'lte',
  'gt',
  'gte',
]);

const COMPARISON_OPERATORS: ReadonlyArray<readonly [string, string]> = [
  ['equals', 'eq'],
  ['not', 'neq'],
  ['lt', 'lt'],
  ['lte', 'lte'],
  ['gt', 'gt'],
  ['gte', 'gte'],
];

function isPlainFilterObject(val: any): val is Record<string, any> {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    !Array.isArray(val) &&
    !(val instanceof Date)
  );
}

function hasFilterOperators(val: any): boolean {
  return (
    isPlainFilterObject(val) &&
    Object.keys(val).some((k) => FILTER_OPERATOR_KEYS.has(k))
  );
}

function hasActiveFilterOperators(val: any): boolean {
  return (
    isPlainFilterObject(val) &&
    Object.entries(val).some(
      ([k, v]) => FILTER_OPERATOR_KEYS.has(k) && v !== undefined,
    )
  );
}

function buildCondition(row: any, key: string, val: any, andFn?: any): any {
  if (isPlainFilterObject(val)) {
    const predicates: any[] = [];
    const useInsensitive = val.mode === 'insensitive';

    if ('contains' in val && val.contains !== undefined) {
      const pattern = `%${val.contains}%`;
      predicates.push(useInsensitive ? row[key].ilike(pattern) : row[key].like(pattern));
    }
    if ('startsWith' in val && val.startsWith !== undefined) {
      const pattern = `${val.startsWith}%`;
      predicates.push(useInsensitive ? row[key].ilike(pattern) : row[key].like(pattern));
    }
    if ('endsWith' in val && val.endsWith !== undefined) {
      const pattern = `%${val.endsWith}`;
      predicates.push(useInsensitive ? row[key].ilike(pattern) : row[key].like(pattern));
    }
    if ('in' in val && Array.isArray(val.in)) {
      predicates.push(row[key].in(val.in));
    }
    if ('notIn' in val && Array.isArray(val.notIn)) {
      predicates.push(row[key].notIn(val.notIn));
    }

    for (const [prismaOp, ormMethod] of COMPARISON_OPERATORS) {
      if (prismaOp in val && val[prismaOp] !== undefined) {
        predicates.push(row[key][ormMethod](val[prismaOp]));
      }
    }

    if (predicates.length === 1) {
      return predicates[0];
    }
    if (predicates.length > 1) {
      return andFn ? andFn(...predicates) : predicates[0];
    }
  }
  return row[key].eq(val);
}

async function applyWhere(col: any, where: any, orFn?: any, andFn?: any) {
  if (!where || Object.keys(where).length === 0) return col;
  const unpacked = unpackWhere(where);
  const simpleWhere: any = {};
  const complexPredicates: Array<(row: any) => any> = [];

  for (const [key, val] of Object.entries(unpacked)) {
    if (val === undefined) {
      continue;
    }
    if (key === 'OR' && Array.isArray(val)) {
      complexPredicates.push((row) => {
        const conditions = val.map((sub: any) => {
          const subConditions: any[] = [];
          for (const [sk, sv] of Object.entries(sub)) {
            if (sv === undefined) continue;
            subConditions.push(buildCondition(row, sk, sv, andFn));
          }
          return subConditions.length === 1 ? subConditions[0] : (andFn)(...subConditions);
        });
        return (orFn)(...conditions);
      });
      continue;
    }
    if (key === 'AND' && Array.isArray(val)) {
      for (const sub of val) {
        for (const [sk, sv] of Object.entries(sub)) {
          if (sv === undefined) continue;
          complexPredicates.push((row) => buildCondition(row, sk, sv, andFn));
        }
      }
      continue;
    }
    if (isPlainFilterObject(val)) {
      if (hasFilterOperators(val)) {
        if (hasActiveFilterOperators(val)) {
          complexPredicates.push((row) => buildCondition(row, key, val, andFn));
        }
        continue;
      }
      if ('some' in val || 'every' in val || 'none' in val) {
        if ('some' in val && (val as any).some) {
          const sub = (val as any).some;
          complexPredicates.push((row) =>
            row[key].some((subRow: any) => {
              const conds = Object.entries(sub)
                .filter(([, sv]) => sv !== undefined)
                .map(([sk, sv]) => buildCondition(subRow, sk, sv, andFn));
              return conds.length === 1 ? conds[0] : (andFn)(...conds);
            }),
          );
        }
        continue;
      }
    }
    simpleWhere[key] = val;
  }

  let resultCol = col;
  if (Object.keys(simpleWhere).length > 0) {
    resultCol = resultCol.where(simpleWhere);
  }
  for (const pred of complexPredicates) {
    resultCol = resultCol.where(pred);
  }
  return resultCol;
}

function cleanData(data: any): { clean: any; postOps: Array<(created: any, client: any) => Promise<void>> } {
  if (!data || typeof data !== 'object') return { clean: data, postOps: [] };
  const clean: any = {};
  const postOps: Array<(created: any, client: any) => Promise<void>> = [];

  for (const [key, val] of Object.entries(data)) {
    if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
      if ('connect' in val && (val as any).connect && typeof (val as any).connect === 'object') {
        const connectId = (val as any).connect.id;
        if (connectId !== undefined) {
          clean[`${key}Id`] = connectId;
          continue;
        }
      }
      if ('create' in val && (val as any).create) {
        const createVal = (val as any).create;
        if (key === 'tags' && Array.isArray(createVal)) {
          postOps.push(async (created, client) => {
            const resourceId = created.id;
            const tagIds = createVal
              .map((item: any) => item?.tag?.connect?.id || item?.tagId)
              .filter(Boolean);
            if (tagIds.length > 0) {
              const rows = tagIds.map((tagId: string) => ({
                id: `${resourceId}_${tagId}`,
                resourceId,
                tagId,
              }));
              await client.orm.public.ResourceTag.createAll(rows);
            }
          });
          continue;
        }
      }
    }
    clean[key] = val;
  }
  return { clean, postOps };
}

export function isTransientConnectionError(error: any): boolean {
  if (!error || typeof error !== 'object') return false;
  if (error.kind === 'sql_connection' && error.transient === true) return true;
  if (error.name === 'SqlConnectionError' && error.transient === true) return true;
  if (error.cause && isTransientConnectionError(error.cause)) return true;
  const msg = error.message || '';
  if (
    (error.kind === 'sql_connection' ||
      error.name === 'SqlConnectionError' ||
      msg.includes('SqlConnectionError')) &&
    (msg.includes('ECONNRESET') ||
      msg.includes('ETIMEDOUT') ||
      msg.includes('EPIPE') ||
      msg.includes('Connection terminated unexpectedly') ||
      msg.includes('connection reset'))
  ) {
    return true;
  }
  return false;
}

export class Prisma8ModelDelegate<T = any> {
  private orFn: any = null;
  private andFn: any = null;

  constructor(
    private readonly getClient: () => Promise<any>,
    private readonly modelName: string,
  ) {}

  private async ensureCombinators() {
    if (!this.orFn || !this.andFn) {
      try {
        const { or, and } = await import('@prisma/orm-postgres/orm-client');
        this.orFn = or;
        this.andFn = and;
      } catch {
        // Fallback for test environments where dynamic import is restricted (e.g. Jest VM)
        this.orFn = (...args: any[]) => args;
        this.andFn = (...args: any[]) => args;
      }
    }
  }

  private async getCollection() {
    const client = await this.getClient();
    return client.orm.public[this.modelName];
  }

  private async executeRead<R>(operation: () => Promise<R>): Promise<R> {
    let attempt = 0;
    while (true) {
      try {
        return await operation();
      } catch (e) {
        if (attempt === 0 && isTransientConnectionError(e)) {
          attempt++;
          continue;
        }
        return this.mapError(e);
      }
    }
  }

  private mapError(error: any): never {
    const code = error?.code || error?.cause?.code || error?.sqlState;
    const msg = error?.message || 'Database query error';

    if (code === '23505' || msg.includes('unique constraint') || msg.includes('duplicate key')) {
      throw new Prisma.PrismaClientKnownRequestError(
        `Unique constraint failed on the fields for model ${this.modelName}`,
        {
          code: 'P2002',
          clientVersion: '8.0.0',
        },
      );
    }
    if (code === '23503' || msg.includes('foreign key constraint')) {
      throw new Prisma.PrismaClientKnownRequestError(
        `Foreign key constraint failed on the field for model ${this.modelName}`,
        {
          code: 'P2003',
          clientVersion: '8.0.0',
        },
      );
    }
    if (code === 'P2025' || msg.includes('Record to update not found') || msg.includes('Record to delete not found')) {
      throw new Prisma.PrismaClientKnownRequestError(
        `An operation failed because it depends on one or more records that were required but not found.`,
        {
          code: 'P2025',
          clientVersion: '8.0.0',
        },
      );
    }
    throw error;
  }

  private applyIncludes(collection: any, include?: Record<string, any>) {
    if (!include) return collection;
    let col = collection;
    for (const [key, value] of Object.entries(include)) {
      if (value === true) {
        col = col.include(key);
      } else if (typeof value === 'object' && value !== null) {
        col = col.include(key, (branch: any) => {
          let b = branch;
          if (value.include) {
            b = this.applyIncludes(b, value.include);
          }
          if (value.where) {
            b = b.where(value.where);
          }
          if (value.orderBy) {
            b = this.applyOrderBy(b, value.orderBy);
          }
          if (value.take !== undefined) {
            b = b.limit(value.take);
          }
          return b;
        });
      }
    }
    return col;
  }

  private applyOrderBy(collection: any, orderBy?: any) {
    if (!orderBy) return collection;
    if (Array.isArray(orderBy)) {
      return collection.orderBy(
        orderBy.map((o) => (row: any) => {
          const [field, dir] = Object.entries(o)[0];
          return dir === 'desc' ? row[field].desc() : row[field].asc();
        }),
      );
    }
    const [field, dir] = Object.entries(orderBy)[0];
    return collection.orderBy((row: any) =>
      dir === 'desc' ? row[field].desc() : row[field].asc(),
    );
  }

  async findUnique(args: { where: any; include?: any; select?: any }): Promise<T | null> {
    return this.executeRead(async () => {
      await this.ensureCombinators();
      let col = await this.getCollection();
      col = await applyWhere(col, args.where, this.orFn, this.andFn);
      col = this.applyIncludes(col, args.include);
      const result = await col.first();
      return result ?? null;
    });
  }

  async findFirst(args?: {
    where?: any;
    include?: any;
    select?: any;
    orderBy?: any;
  }): Promise<T | null> {
    return this.executeRead(async () => {
      await this.ensureCombinators();
      let col = await this.getCollection();
      if (args?.where) {
        col = await applyWhere(col, args.where, this.orFn, this.andFn);
      }
      col = this.applyIncludes(col, args?.include);
      col = this.applyOrderBy(col, args?.orderBy);
      const result = await col.first();
      return result ?? null;
    });
  }

  async findMany(args?: {
    where?: any;
    include?: any;
    select?: any;
    orderBy?: any;
    skip?: number;
    take?: number;
  }): Promise<T[]> {
    return this.executeRead(async () => {
      await this.ensureCombinators();
      let col = await this.getCollection();
      if (args?.where) {
        col = await applyWhere(col, args.where, this.orFn, this.andFn);
      }
      col = this.applyIncludes(col, args?.include);
      col = this.applyOrderBy(col, args?.orderBy);
      if (args?.skip !== undefined) {
        col = col.offset(args.skip);
      }
      if (args?.take !== undefined) {
        col = col.limit(args.take);
      }
      return await col.all();
    });
  }

  async create(args: { data: any; include?: any; select?: any }): Promise<T> {
    try {
      const client = await this.getClient();
      const col = client.orm.public[this.modelName];
      const { clean, postOps } = cleanData(args.data);
      let targetCol = this.applyIncludes(col, args.include);
      const created = await targetCol.create(clean);
      for (const op of postOps) {
        await op(created, client);
      }
      return created;
    } catch (e) {
      return this.mapError(e);
    }
  }

  async createMany(args: { data: any[]; skipDuplicates?: boolean }): Promise<{ count: number }> {
    try {
      const col = await this.getCollection();
      const cleaned = args.data.map((d) => cleanData(d).clean);
      const results = await col.createAll(cleaned);
      return { count: Array.isArray(results) ? results.length : args.data.length };
    } catch (e) {
      return this.mapError(e);
    }
  }

  async update(args: { where: any; data: any; include?: any; select?: any }): Promise<T> {
    try {
      await this.ensureCombinators();
      const rawCol = await this.getCollection();
      let col = await applyWhere(rawCol, args.where, this.orFn, this.andFn);
      col = this.applyIncludes(col, args.include);
      const { clean } = cleanData(args.data);
      const res = await col.update(clean);
      if (!res) {
        throw new Prisma.PrismaClientKnownRequestError(
          `Record to update not found.`,
          {
            code: 'P2025',
            clientVersion: '8.0.0',
          },
        );
      }
      return res;
    } catch (e) {
      return this.mapError(e);
    }
  }

  async updateMany(args: { where?: any; data: any }): Promise<{ count: number }> {
    try {
      await this.ensureCombinators();
      let col = await this.getCollection();
      if (args?.where) {
        col = await applyWhere(col, args.where, this.orFn, this.andFn);
      }
      const { clean } = cleanData(args.data);
      const count = await col.updateAndCount(clean);
      return { count: typeof count === 'number' ? count : 1 };
    } catch (e) {
      return this.mapError(e);
    }
  }

  async delete(args: { where: any }): Promise<T> {
    try {
      await this.ensureCombinators();
      const rawCol = await this.getCollection();
      const col = await applyWhere(rawCol, args.where, this.orFn, this.andFn);
      const res = await col.delete();
      if (!res) {
        throw new Prisma.PrismaClientKnownRequestError(
          `Record to delete not found.`,
          {
            code: 'P2025',
            clientVersion: '8.0.0',
          },
        );
      }
      return res;
    } catch (e) {
      return this.mapError(e);
    }
  }

  async deleteMany(args?: { where?: any }): Promise<{ count: number }> {
    try {
      await this.ensureCombinators();
      let col = await this.getCollection();
      if (args?.where) {
        col = await applyWhere(col, args.where, this.orFn, this.andFn);
      }
      const count = await col.deleteAndCount();
      return { count: typeof count === 'number' ? count : 0 };
    } catch (e) {
      return this.mapError(e);
    }
  }

  async count(args?: { where?: any }): Promise<number> {
    return this.executeRead(async () => {
      await this.ensureCombinators();
      let col = await this.getCollection();
      if (args?.where) {
        col = await applyWhere(col, args.where, this.orFn, this.andFn);
      }
      const res = await col.aggregate((a: any) => ({ count: a.count() }));
      return res?.count ?? 0;
    });
  }

  async upsert(args: {
    where: any;
    create: any;
    update: any;
    include?: any;
    select?: any;
  }): Promise<T> {
    try {
      let col = await this.getCollection();
      col = this.applyIncludes(col, args.include);
      const { clean: cleanCreate } = cleanData(args.create);
      const { clean: cleanUpdate } = cleanData(args.update);
      return await col.upsert({
        create: cleanCreate,
        update: cleanUpdate,
      });
    } catch (e) {
      return this.mapError(e);
    }
  }
}

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private _db: any = null;
  private readonly connectionString: string;
  private readonly poolMax: number;

  public readonly user: Prisma8ModelDelegate;
  public readonly category: Prisma8ModelDelegate;
  public readonly tag: Prisma8ModelDelegate;
  public readonly resource: Prisma8ModelDelegate;
  public readonly collection: Prisma8ModelDelegate;
  public readonly collectionResource: Prisma8ModelDelegate;
  public readonly savedResource: Prisma8ModelDelegate;
  public readonly passwordResetToken: Prisma8ModelDelegate;
  public readonly githubAccount: Prisma8ModelDelegate;
  public readonly githubOAuthState: Prisma8ModelDelegate;
  public readonly accountDeletionRequest: Prisma8ModelDelegate;
  public readonly resourceTag: Prisma8ModelDelegate;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL is required for PrismaService runtime connection.',
      );
    }
    this.connectionString = connectionString;

    let max = 5;
    if (process.env.DB_POOL_MAX !== undefined) {
      const parsedMax = Number(process.env.DB_POOL_MAX);
      if (!Number.isInteger(parsedMax) || parsedMax <= 0) {
        throw new Error('DB_POOL_MAX must be a positive integer.');
      }
      max = parsedMax;
    }
    this.poolMax = max;

    const getClient = () => this.getDb();

    this.user = new Prisma8ModelDelegate(getClient, 'User');
    this.category = new Prisma8ModelDelegate(getClient, 'Category');
    this.tag = new Prisma8ModelDelegate(getClient, 'Tag');
    this.resource = new Prisma8ModelDelegate(getClient, 'Resource');
    this.collection = new Prisma8ModelDelegate(getClient, 'Collection');
    this.collectionResource = new Prisma8ModelDelegate(
      getClient,
      'CollectionResource',
    );
    this.savedResource = new Prisma8ModelDelegate(
      getClient,
      'SavedResource',
    );
    this.passwordResetToken = new Prisma8ModelDelegate(
      getClient,
      'PasswordResetToken',
    );
    this.githubAccount = new Prisma8ModelDelegate(
      getClient,
      'GithubAccount',
    );
    this.githubOAuthState = new Prisma8ModelDelegate(
      getClient,
      'GithubOAuthState',
    );
    this.accountDeletionRequest = new Prisma8ModelDelegate(
      getClient,
      'AccountDeletionRequest',
    );
    this.resourceTag = new Prisma8ModelDelegate(
      getClient,
      'ResourceTag',
    );
  }

  async getDb(): Promise<any> {
    if (!this._db) {
      this._db = await getPrisma8Client(this.connectionString, this.poolMax);
    }
    return this._db;
  }

  get db(): any {
    return this._db;
  }

  async onModuleInit() {
    if (this.connectionString) {
      await this.$connect();
    }
  }

  async onModuleDestroy() {
    this.logger.log('Disconnecting Prisma 8 database connection pool...');
    await this.$disconnect();
    this.logger.log('Prisma 8 database connection pool disconnected.');
  }

  async $connect() {
    const db = await this.getDb();
    if (this.connectionString) {
      await db.connect({ url: this.connectionString });
    }
  }

  async $disconnect() {
    if (this._db) {
      await this._db.close();
      this._db = null;
    }
  }

  async $transaction<T>(
    arg: ((tx: any) => Promise<T>) | Promise<any>[],
  ): Promise<any> {
    if (typeof arg === 'function') {
      const db = await this.getDb();
      return db.transaction(async (tx: any) => {
        const getTx = async () => tx;
        const txPrisma = {
          db: tx,
          user: new Prisma8ModelDelegate(getTx, 'User'),
          category: new Prisma8ModelDelegate(getTx, 'Category'),
          tag: new Prisma8ModelDelegate(getTx, 'Tag'),
          resource: new Prisma8ModelDelegate(getTx, 'Resource'),
          collection: new Prisma8ModelDelegate(getTx, 'Collection'),
          collectionResource: new Prisma8ModelDelegate(getTx, 'CollectionResource'),
          savedResource: new Prisma8ModelDelegate(getTx, 'SavedResource'),
          passwordResetToken: new Prisma8ModelDelegate(getTx, 'PasswordResetToken'),
          githubAccount: new Prisma8ModelDelegate(getTx, 'GithubAccount'),
          githubOAuthState: new Prisma8ModelDelegate(getTx, 'GithubOAuthState'),
          accountDeletionRequest: new Prisma8ModelDelegate(getTx, 'AccountDeletionRequest'),
          resourceTag: new Prisma8ModelDelegate(getTx, 'ResourceTag'),
        };
        return arg(txPrisma);
      });
    }

    if (Array.isArray(arg)) {
      return Promise.all(arg);
    }

    throw new Error('Unsupported argument type for $transaction');
  }

  async $queryRaw(query: any, ...params: any[]): Promise<any> {
    let attempt = 0;
    while (true) {
      try {
        const db = await this.getDb();
        if (typeof query === 'string') {
          const plan = db.raw.sql([query] as any, ...params).returnsRow({}).build();
          return await db.query(plan);
        }
        if (Array.isArray(query)) {
          const plan = db.raw.sql(query as any, ...params).returnsRow({}).build();
          return await db.query(plan);
        }
        if (query && typeof query === 'object') {
          if (Array.isArray(query.strings) && Array.isArray(query.values)) {
            const plan = db.raw.sql(query.strings as any, ...query.values).returnsRow({}).build();
            return await db.query(plan);
          }
          if ('raw' in query && Array.isArray((query as any).raw)) {
            const plan = db.raw.sql(query as any, ...params).returnsRow({}).build();
            return await db.query(plan);
          }
        }
        return await db.query(query);
      } catch (e) {
        if (attempt === 0 && isTransientConnectionError(e)) {
          attempt++;
          continue;
        }
        throw e;
      }
    }
  }
}
