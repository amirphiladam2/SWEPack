import 'dotenv/config';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { getPrisma8Client } from './db.js';

type AdvisorySqlPlanBuilder = {
  returnsRow(shape: Record<string, unknown>): { build(): object };
};

type AdvisoryRawClient = {
  raw: {
    sql(strings: TemplateStringsArray): AdvisorySqlPlanBuilder;
  };
};

type AdvisoryQueryClient = {
  query(plan: object): Promise<unknown>;
};

function isAdvisoryRawClient(value: unknown): value is AdvisoryRawClient {
  if (typeof value !== 'object' || value === null || !('raw' in value)) {
    return false;
  }
  const raw = value.raw;
  return (
    typeof raw === 'object' &&
    raw !== null &&
    'sql' in raw &&
    typeof raw.sql === 'function'
  );
}

function isAdvisoryQueryClient(value: unknown): value is AdvisoryQueryClient {
  return (
    typeof value === 'object' &&
    value !== null &&
    'query' in value &&
    typeof value.query === 'function'
  );
}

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

interface AtomicUpdateOp {
  field: string;
  op: 'increment' | 'decrement' | 'multiply' | 'divide';
  value: number;
}

interface PreparedMutationData {
  clean: any;
  postOps: Array<(record: any, client: any) => Promise<void>>;
  atomicOps: AtomicUpdateOp[];
}

const ATOMIC_OPERATOR_KEYS = new Set([
  'increment',
  'decrement',
  'multiply',
  'divide',
  'set',
]);

const NUMERIC_ATOMIC_OPS = ['increment', 'decrement', 'multiply', 'divide'] as const;

const COMPOSITE_MODEL_PRIMARY_KEYS: Record<string, readonly string[]> = {
  CollectionResource: ['collectionId', 'resourceId'],
  ResourceTag: ['resourceId', 'tagId'],
  SavedResource: ['userId', 'resourceId'],
};

function getTablePrimaryKeyFields(
  collection: any,
  modelName: string,
): readonly string[] | undefined {
  const contract = collection?.contract;
  const domainModel = contract?.domain?.namespaces?.public?.models?.[modelName];
  const tableName =
    collection?.tableName ?? domainModel?.storage?.table ?? modelName;
  const pkColumns: string[] | undefined =
    contract?.storage?.namespaces?.public?.entries?.table?.[tableName]?.primaryKey
      ?.columns;

  if (Array.isArray(pkColumns) && pkColumns.length > 0) {
    const fieldMap: Record<string, { column: string }> | undefined =
      domainModel?.storage?.fields;
    if (fieldMap) {
      return pkColumns.map((colName) => {
        const entry = Object.entries(fieldMap).find(
          ([, spec]) => spec?.column === colName,
        );
        return entry ? entry[0] : colName;
      });
    }
    return pkColumns;
  }

  return COMPOSITE_MODEL_PRIMARY_KEYS[modelName];
}

function resolveRowIdentityWhere(
  collection: any,
  modelName: string,
  row: Record<string, any>,
): Record<string, any> | undefined {
  if (!row || typeof row !== 'object') return undefined;

  const pkFields = getTablePrimaryKeyFields(collection, modelName);
  if (pkFields && pkFields.length > 0) {
    const where: Record<string, any> = {};
    let hasAllFields = true;
    for (const field of pkFields) {
      if (row[field] === undefined) {
        hasAllFields = false;
        break;
      }
      where[field] = row[field];
    }
    if (hasAllFields) {
      return where;
    }
  }

  if (row.id !== undefined) {
    return { id: row.id };
  }

  return undefined;
}

function isMutationOperatorObject(val: any): val is Record<string, any> {
  if (!isPlainFilterObject(val)) return false;
  const definedEntries = Object.entries(val).filter(([, v]) => v !== undefined);
  return (
    definedEntries.length > 0 &&
    definedEntries.every(([k]) => ATOMIC_OPERATOR_KEYS.has(k))
  );
}

/**
 * Translates Prisma-style nested relation writes and atomic scalar operators
 * into `@prisma/orm-postgres` scalar fields, atomic read-modify-write specs,
 * and transactional post-operations.
 */
function cleanData(data: any): PreparedMutationData {
  if (!data || typeof data !== 'object') {
    return { clean: data, postOps: [], atomicOps: [] };
  }
  const clean: any = {};
  const postOps: Array<(record: any, client: any) => Promise<void>> = [];
  const atomicOps: AtomicUpdateOp[] = [];

  for (const [key, val] of Object.entries(data)) {
    if (isPlainFilterObject(val)) {
      if ('connect' in val && val.connect && typeof val.connect === 'object') {
        const connectId = (val as any).connect.id;
        if (connectId !== undefined) {
          clean[`${key}Id`] = connectId;
          continue;
        }
      }
      if ('disconnect' in val && val.disconnect === true) {
        clean[`${key}Id`] = null;
        continue;
      }
      if (key === 'tags' && ('deleteMany' in val || 'create' in val)) {
        if ('deleteMany' in val && val.deleteMany !== undefined) {
          const deleteFilter =
            val.deleteMany && typeof val.deleteMany === 'object'
              ? val.deleteMany
              : {};
          postOps.push(async (record, client) => {
            const resourceId = record?.id;
            if (!resourceId) return;
            const rtCol = client.orm.public.ResourceTag;
            const target = rtCol.where({ ...deleteFilter, resourceId });
            await target.deleteAndCount();
          });
        }
        if ('create' in val && Array.isArray(val.create)) {
          const createVal = val.create;
          postOps.push(async (created, client) => {
            const resourceId = created.id;
            const tagIds = createVal
              .map((item: any) => item?.tag?.connect?.id || item?.tagId)
              .filter(Boolean);
            if (tagIds.length > 0) {
              const rows = tagIds.map((tagId: string) => ({
                resourceId,
                tagId,
              }));
              await client.orm.public.ResourceTag.createAll(rows);
            }
          });
        }
        continue;
      }
      if (key === 'githubAccounts' && 'create' in val && val.create) {
        const rawCreate = val.create;
        const entries = Array.isArray(rawCreate) ? rawCreate : [rawCreate];
        postOps.push(async (created, client) => {
          if (!created?.id) {
            throw new Error(
              'Cannot create nested githubAccounts without parent user id.',
            );
          }
          for (const entry of entries) {
            const cleanedEntry = cleanData(entry).clean;
            await client.orm.public.GithubAccount.create({
              ...cleanedEntry,
              userId: created.id,
            });
          }
        });
        continue;
      }
      if (isMutationOperatorObject(val)) {
        if ('set' in val && val.set !== undefined) {
          clean[key] = val.set;
        }
        for (const op of NUMERIC_ATOMIC_OPS) {
          if (op in val && val[op] !== undefined) {
            if (op === 'divide' && val[op] === 0) {
              throw new Error(`Division by zero in update operator for "${key}"`);
            }
            atomicOps.push({ field: key, op, value: Number(val[op]) });
          }
        }
        continue;
      }
    }
    clean[key] = val;
  }
  return { clean, postOps, atomicOps };
}

function applyAtomicOpsToRow(
  existing: Record<string, any>,
  clean: Record<string, any>,
  atomicOps: AtomicUpdateOp[],
): Record<string, any> {
  const next = { ...clean };
  for (const { field, op, value } of atomicOps) {
    const current = Number(existing?.[field] ?? 0);
    switch (op) {
      case 'increment':
        next[field] = current + value;
        break;
      case 'decrement':
        next[field] = current - value;
        break;
      case 'multiply':
        next[field] = current * value;
        break;
      case 'divide':
        next[field] = current / value;
        break;
    }
  }
  return next;
}

function projectRelationEntries(
  value: Record<string, any>,
  entries: Array<[string, any]>,
  out: Record<string, any>,
  skipKeys?: Set<string>,
) {
  for (const [key, spec] of entries) {
    if (!spec || skipKeys?.has(key)) continue;
    if (spec === true) {
      if (key in value) {
        out[key] = value[key];
      }
      continue;
    }
    if (typeof spec === 'object') {
      const raw = value[key];
      if (raw === null || raw === undefined) {
        out[key] = raw;
      } else if (
        raw &&
        typeof raw === 'object' &&
        !Array.isArray(raw) &&
        'rows' in raw &&
        'count' in raw
      ) {
        out[key] = projectSelection(raw.rows, spec.select, spec.include);
      } else {
        out[key] = projectSelection(raw, spec.select, spec.include);
      }
    }
  }
}

function applyCountProjection(
  value: Record<string, any>,
  out: Record<string, any>,
  countSpec: any,
  explicitKeys: Set<string>,
) {
  if (!countSpec || typeof countSpec !== 'object') return;
  const selectMap =
    countSpec.select && typeof countSpec.select === 'object'
      ? countSpec.select
      : null;

  if (!selectMap) {
    if (value._count !== undefined) {
      out._count = value._count;
    }
    return;
  }

  const countOut: Record<string, number> = {};
  for (const [relName, enabled] of Object.entries(selectMap)) {
    if (!enabled) continue;
    const rawRel = value[relName];
    if (typeof rawRel === 'number') {
      countOut[relName] = rawRel;
    } else if (
      rawRel &&
      typeof rawRel === 'object' &&
      !Array.isArray(rawRel) &&
      'count' in rawRel
    ) {
      countOut[relName] = Number((rawRel as any).count ?? 0);
    } else if (Array.isArray(rawRel)) {
      countOut[relName] = rawRel.length;
    } else if (
      value._count &&
      typeof value._count === 'object' &&
      relName in value._count
    ) {
      countOut[relName] = Number(value._count[relName] ?? 0);
    } else if (rawRel !== undefined && rawRel !== null) {
      countOut[relName] = Number(rawRel);
    } else {
      countOut[relName] = 0;
    }

    if (!explicitKeys.has(relName)) {
      delete out[relName];
    }
  }
  out._count = countOut;
}

/**
 * Shapes returned record(s) to match Prisma `select` / `include` field trees,
 * including combined `select`+`include` branches, `_count` projections, and
 * relation-only selections where SQL also fetches parent join columns.
 */
function projectSelection(
  value: any,
  select?: Record<string, any>,
  include?: Record<string, any>,
): any {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => projectSelection(item, select, include));
  }
  if (typeof value !== 'object' || value instanceof Date) {
    return value;
  }

  if (!select && !include) {
    return value;
  }

  const out: Record<string, any> = select ? {} : { ...value };
  const skipKeys = new Set(['_count']);
  const explicitKeys = new Set<string>();

  if (select) {
    const selectEntries = Object.entries(select);
    for (const [k, v] of selectEntries) {
      if (v && k !== '_count') explicitKeys.add(k);
    }
    projectRelationEntries(value, selectEntries, out, skipKeys);
  }

  if (include) {
    const includeEntries = Object.entries(include);
    for (const [k, v] of includeEntries) {
      if (v && k !== '_count') explicitKeys.add(k);
    }
    if (select) {
      projectRelationEntries(value, includeEntries, out, skipKeys);
    } else {
      for (const [key, spec] of includeEntries) {
        if (!spec || key === '_count') continue;
        if (typeof spec === 'object') {
          const raw = value[key];
          if (raw === null || raw === undefined) continue;
          if (
            raw &&
            typeof raw === 'object' &&
            !Array.isArray(raw) &&
            'rows' in raw &&
            'count' in raw
          ) {
            out[key] = projectSelection(raw.rows, spec.select, spec.include);
          } else if (spec.select || spec.include) {
            out[key] = projectSelection(raw, spec.select, spec.include);
          }
        }
      }
    }
  }

  const countSpec = select?._count ?? include?._count;
  if (countSpec) {
    applyCountProjection(value, out, countSpec, explicitKeys);
  }

  return out;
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

  private extractUniqueTarget(error: any): string[] | string | undefined {
    const existingTarget = error?.meta?.target;
    if (typeof existingTarget === 'string' && existingTarget.trim().length > 0) {
      return existingTarget.trim();
    }
    if (
      Array.isArray(existingTarget) &&
      existingTarget.every((item): item is string => typeof item === 'string')
    ) {
      const normalized = existingTarget.map((item) => item.trim()).filter(Boolean);
      if (normalized.length > 0) {
        return normalized;
      }
    }

    const targets: string[] = [];
    const addTarget = (value: unknown) => {
      if (typeof value !== 'string') {
        return;
      }
      const trimmed = value.trim().replace(/^"(.*)"$/, '$1');
      if (trimmed && !targets.includes(trimmed)) {
        targets.push(trimmed);
      }
    };

    addTarget(error?.column);
    addTarget(error?.cause?.column);

    const detail =
      typeof error?.detail === 'string'
        ? error.detail
        : typeof error?.cause?.detail === 'string'
          ? error.cause.detail
          : undefined;
    if (detail) {
      const detailMatch = detail.match(/Key\s*\(([^)]+)\)\s*=/i);
      if (detailMatch?.[1]) {
        for (const column of detailMatch[1].split(',')) {
          addTarget(column);
        }
      }
    }

    addTarget(error?.constraint);
    addTarget(error?.cause?.constraint);

    for (const rawMessage of [error?.message, error?.cause?.message]) {
      if (typeof rawMessage !== 'string') {
        continue;
      }
      const constraintMatch = rawMessage.match(/unique constraint\s+"([^"]+)"/i);
      if (constraintMatch?.[1]) {
        addTarget(constraintMatch[1]);
      }
    }

    return targets.length > 0 ? targets : undefined;
  }

  private mapError(error: any): never {
    const codes = [
      error?.code,
      error?.cause?.code,
      error?.sqlState,
      error?.cause?.sqlState,
    ];
    const msg = typeof error?.message === 'string' ? error.message : 'Database query error';

    if (
      codes.includes('23505') ||
      msg.includes('unique constraint') ||
      msg.includes('duplicate key')
    ) {
      const target = this.extractUniqueTarget(error);
      throw new Prisma.PrismaClientKnownRequestError(
        `Unique constraint failed on the fields for model ${this.modelName}`,
        {
          code: 'P2002',
          clientVersion: '8.0.0',
          ...(target ? { meta: { target } } : {}),
        },
      );
    }
    if (codes.includes('23503') || msg.includes('foreign key constraint')) {
      throw new Prisma.PrismaClientKnownRequestError(
        `Foreign key constraint failed on the field for model ${this.modelName}`,
        {
          code: 'P2003',
          clientVersion: '8.0.0',
        },
      );
    }
    if (
      codes.includes('P2025') ||
      msg.includes('Record to update not found') ||
      msg.includes('Record to delete not found')
    ) {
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

  private applySelection(collection: any, select?: Record<string, any>) {
    if (!select) return collection;
    const scalarFields: string[] = [];
    const relationIncludes: Record<string, any> = {};

    for (const [key, value] of Object.entries(select)) {
      if (key === '_count') {
        if (value) relationIncludes._count = value;
      } else if (value === true) {
        scalarFields.push(key);
      } else if (value && typeof value === 'object') {
        relationIncludes[key] = value;
      }
    }

    let col = collection;
    if (scalarFields.length > 0 && typeof col.select === 'function') {
      col = col.select(...scalarFields);
    }
    if (Object.keys(relationIncludes).length > 0) {
      col = this.applyIncludes(col, relationIncludes);
    }
    return col;
  }

  private applyReadProjection(
    collection: any,
    args?: { include?: any; select?: any },
  ) {
    if (args?.select) {
      return this.applySelection(collection, args.select);
    }
    return this.applyIncludes(collection, args?.include);
  }

  private applyWriteIncludes(
    collection: any,
    args?: { include?: any; select?: any },
  ) {
    if (args?.select) {
      const relationIncludes: Record<string, any> = {};
      for (const [key, value] of Object.entries(args.select)) {
        if (value && typeof value === 'object') {
          relationIncludes[key] = value;
        }
      }
      return this.applyIncludes(collection, relationIncludes);
    }
    return this.applyIncludes(collection, args?.include);
  }

  private refineRelationBranch(branch: any, value: Record<string, any>) {
    let b = branch;
    if (value.select) {
      b = this.applySelection(b, value.select);
    }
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
  }

  private applyIncludes(collection: any, include?: Record<string, any>) {
    if (!include) return collection;
    let col = collection;
    const countSelect =
      include._count &&
      typeof include._count === 'object' &&
      include._count.select &&
      typeof include._count.select === 'object'
        ? include._count.select
        : null;
    const handledCountKeys = new Set<string>();

    for (const [key, value] of Object.entries(include)) {
      if (key === '_count' || !value) continue;

      const countSpec = countSelect ? countSelect[key] : undefined;
      if (countSpec) {
        handledCountKeys.add(key);
        col = col.include(key, (branch: any) => {
          const rowsBranch =
            typeof value === 'object' && value !== null
              ? this.refineRelationBranch(branch, value)
              : branch;
          const filteredCountBranch =
            typeof countSpec === 'object' && countSpec.where
              ? branch.where(countSpec.where)
              : branch;
          if (typeof branch.combine === 'function') {
            return branch.combine({
              rows: rowsBranch,
              count: filteredCountBranch.count(),
            });
          }
          return rowsBranch;
        });
        continue;
      }

      if (value === true) {
        col = col.include(key);
      } else if (typeof value === 'object' && value !== null) {
        col = col.include(key, (branch: any) =>
          this.refineRelationBranch(branch, value),
        );
      }
    }

    if (countSelect) {
      for (const [relName, countVal] of Object.entries(countSelect)) {
        if (!countVal || handledCountKeys.has(relName)) continue;
        col = col.include(relName, (branch: any) => {
          const target =
            typeof countVal === 'object' && (countVal as any).where
              ? branch.where((countVal as any).where)
              : branch;
          return typeof target.count === 'function' ? target.count() : target;
        });
      }
    }

    return col;
  }

  private async reloadAfterWrite(
    col: any,
    record: any,
    args: { include?: any; select?: any },
  ): Promise<any> {
    if (
      (args.include || args.select) &&
      record?.id !== undefined &&
      typeof col.where === 'function'
    ) {
      let reloadCol = col.where({ id: record.id });
      reloadCol = this.applyReadProjection(reloadCol, args);
      if (typeof reloadCol?.first === 'function') {
        const reloaded = await reloadCol.first();
        if (reloaded) {
          return projectSelection(reloaded, args.select, args.include);
        }
      }
    }
    return projectSelection(record, args.select, args.include);
  }

  private async runWithOptionalTransaction<R>(
    operation: (client: any, inTransaction: boolean) => Promise<R>,
  ): Promise<R> {
    const client = await this.getClient();
    if (typeof client?.transaction === 'function') {
      return client.transaction((tx: any) => operation(tx, true));
    }
    return operation(client, false);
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
      col = this.applyReadProjection(col, args);
      const result = await col.first();
      if (result === null || result === undefined) {
        return null;
      }
      return projectSelection(result, args.select, args.include);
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
      col = this.applyReadProjection(col, args);
      col = this.applyOrderBy(col, args?.orderBy);
      const result = await col.first();
      if (result === null || result === undefined) {
        return null;
      }
      return projectSelection(result, args?.select, args?.include);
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
      col = this.applyReadProjection(col, args);
      col = this.applyOrderBy(col, args?.orderBy);
      if (args?.skip !== undefined) {
        col = col.offset(args.skip);
      }
      if (args?.take !== undefined) {
        col = col.limit(args.take);
      }
      const results = await col.all();
      if (!args?.select && !args?.include) {
        return results;
      }
      return projectSelection(results, args?.select, args?.include);
    });
  }

  private async performCreate(
    client: any,
    inTransaction: boolean,
    args: { include?: any; select?: any },
    prepared: PreparedMutationData,
  ): Promise<T> {
    const col = client.orm.public[this.modelName];
    const targetCol = this.applyWriteIncludes(col, args);
    const payload =
      prepared.atomicOps.length > 0
        ? applyAtomicOpsToRow({}, prepared.clean, prepared.atomicOps)
        : prepared.clean;
    const created = await targetCol.create(payload);

    if (prepared.postOps.length > 0) {
      try {
        for (const op of prepared.postOps) {
          await op(created, client);
        }
      } catch (opError) {
        if (!inTransaction && typeof col.where === 'function') {
          const rowWhere = resolveRowIdentityWhere(col, this.modelName, created);
          if (rowWhere) {
            try {
              const cleanupCol = col.where(rowWhere);
              if (typeof cleanupCol?.delete === 'function') {
                await cleanupCol.delete();
              }
            } catch {
              // Ignore cleanup failure; surface the primary write failure.
            }
          }
        }
        throw opError;
      }

      return await this.reloadAfterWrite(col, created, args);
    }

    return projectSelection(created, args.select, args.include);
  }

  private async performUpdate(
    client: any,
    inTransaction: boolean,
    args: { where: any; include?: any; select?: any },
    prepared: PreparedMutationData,
    prelockedExisting?: any,
  ): Promise<T> {
    const rawCol = client.orm.public[this.modelName];
    const whereCol = await applyWhere(
      rawCol,
      args.where,
      this.orFn,
      this.andFn,
    );

    let updatePayload = prepared.clean;
    if (prepared.atomicOps.length > 0) {
      let existing = prelockedExisting;
      if (!existing) {
        const lockCol =
          inTransaction && typeof whereCol.forUpdate === 'function'
            ? whereCol.forUpdate()
            : whereCol;
        existing = await lockCol.first();
      }
      if (!existing) {
        throw new Prisma.PrismaClientKnownRequestError(
          `Record to update not found.`,
          {
            code: 'P2025',
            clientVersion: '8.0.0',
          },
        );
      }
      updatePayload = applyAtomicOpsToRow(
        existing,
        prepared.clean,
        prepared.atomicOps,
      );
    }

    let res: any;
    const isEmptyPayload =
      updatePayload &&
      typeof updatePayload === 'object' &&
      Object.keys(updatePayload).length === 0;
    const writeCol = this.applyWriteIncludes(whereCol, args);

    if (isEmptyPayload && prelockedExisting && typeof writeCol.update !== 'function') {
      res = prelockedExisting;
    } else if (isEmptyPayload && prelockedExisting && args.select) {
      // Bare update({}) with no writes preserves the locked row while letting read projection select exact fields.
      const reloadCol = this.applyReadProjection(whereCol, args);
      res =
        typeof reloadCol?.first === 'function'
          ? (await reloadCol.first()) ?? prelockedExisting
          : prelockedExisting;
    } else {
      res = await writeCol.update(updatePayload);
    }

    if (!res) {
      throw new Prisma.PrismaClientKnownRequestError(
        `Record to update not found.`,
        {
          code: 'P2025',
          clientVersion: '8.0.0',
        },
      );
    }

    if (prepared.postOps.length > 0) {
      for (const op of prepared.postOps) {
        await op(res, client);
      }
      return await this.reloadAfterWrite(rawCol, res, args);
    }

    return projectSelection(res, args.select, args.include);
  }

  async create(args: { data: any; include?: any; select?: any }): Promise<T> {
    try {
      const prepared = cleanData(args.data);
      if (prepared.postOps.length > 0) {
        return await this.runWithOptionalTransaction((client, inTx) =>
          this.performCreate(client, inTx, args, prepared),
        );
      }
      return await this.performCreate(await this.getClient(), false, args, prepared);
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
      const prepared = cleanData(args.data);

      if (prepared.atomicOps.length > 0 || prepared.postOps.length > 0) {
        return await this.runWithOptionalTransaction((client, inTx) =>
          this.performUpdate(client, inTx, args, prepared),
        );
      }
      return await this.performUpdate(await this.getClient(), false, args, prepared);
    } catch (e) {
      return this.mapError(e);
    }
  }

  async updateMany(args: { where?: any; data: any }): Promise<{ count: number }> {
    try {
      await this.ensureCombinators();
      const { clean, atomicOps } = cleanData(args.data);

      if (atomicOps.length === 0) {
        let col = await this.getCollection();
        if (args?.where) {
          col = await applyWhere(col, args.where, this.orFn, this.andFn);
        }
        const count = await col.updateAndCount(clean);
        return { count: typeof count === 'number' ? count : 1 };
      }

      return await this.runWithOptionalTransaction(
        async (client, inTransaction) => {
          const baseCol = client.orm.public[this.modelName];
          const whereCol = args?.where
            ? await applyWhere(baseCol, args.where, this.orFn, this.andFn)
            : baseCol;
          const lockCol =
            inTransaction && typeof whereCol.forUpdate === 'function'
              ? whereCol.forUpdate()
              : whereCol;
          const rows = await lockCol.all();
          if (!Array.isArray(rows) || rows.length === 0) {
            return { count: 0 };
          }

          let updatedCount = 0;
          for (const row of rows) {
            const payload = applyAtomicOpsToRow(row, clean, atomicOps);
            const resolvedWhere = resolveRowIdentityWhere(
              baseCol,
              this.modelName,
              row,
            );
            if (!resolvedWhere && rows.length > 1) {
              throw new Error(
                `Cannot apply per-row atomic updateMany on ${this.modelName}: row lacks primary key fields.`,
              );
            }
            const targetWhere = resolvedWhere ?? args?.where;
            const targetCol = targetWhere
              ? await applyWhere(baseCol, targetWhere, this.orFn, this.andFn)
              : baseCol;
            const updated = await targetCol.update(payload);
            if (updated) {
              updatedCount++;
            }
          }
          return { count: updatedCount };
        },
      );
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
      await this.ensureCombinators();
      const preparedCreate = cleanData(args.create);
      const preparedUpdate = cleanData(args.update);

      const attemptUpsert = async (allowCreate: boolean): Promise<T> =>
        this.runWithOptionalTransaction(async (client, inTransaction) => {
          const rawCol = client.orm.public[this.modelName];
          const whereCol = await applyWhere(
            rawCol,
            args.where,
            this.orFn,
            this.andFn,
          );
          const lockCol =
            inTransaction && typeof whereCol.forUpdate === 'function'
              ? whereCol.forUpdate()
              : whereCol;
          const existing = await lockCol.first();

          if (existing) {
            return await this.performUpdate(
              client,
              inTransaction,
              {
                where: args.where,
                include: args.include,
                select: args.select,
              },
              preparedUpdate,
              existing,
            );
          }

          if (!allowCreate) {
            throw new Prisma.PrismaClientKnownRequestError(
              `Record to update not found.`,
              {
                code: 'P2025',
                clientVersion: '8.0.0',
              },
            );
          }

          return await this.performCreate(
            client,
            inTransaction,
            { include: args.include, select: args.select },
            preparedCreate,
          );
        });

      try {
        return await attemptUpsert(true);
      } catch (err: any) {
        const code = err?.code || err?.cause?.code || err?.sqlState;
        const msg = err?.message || '';
        if (
          code === '23505' ||
          msg.includes('unique constraint') ||
          msg.includes('duplicate key')
        ) {
          return await attemptUpsert(false);
        }
        throw err;
      }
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
  public readonly accountDeletionRecovery: Prisma8ModelDelegate;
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
    this.accountDeletionRecovery = new Prisma8ModelDelegate(
      getClient,
      'AccountDeletionRecovery',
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
          acquireAdvisoryXactLock: async (lockKey: number) => {
            if (!Number.isSafeInteger(lockKey)) {
              throw new Error('Advisory lock key must be a safe integer.');
            }
            const rawOwner = isAdvisoryRawClient(tx)
              ? tx
              : isAdvisoryRawClient(db)
                ? db
                : null;
            if (!rawOwner || !isAdvisoryQueryClient(tx)) {
              throw new Error(
                'PostgreSQL advisory transaction locking is unavailable.',
              );
            }
            const statement = `SELECT pg_advisory_xact_lock(${lockKey})`;
            const templateStrings = Object.assign([statement], {
              raw: [statement],
            });
            const plan = rawOwner.raw
              .sql(templateStrings)
              .returnsRow({})
              .build();
            await tx.query(plan);
          },
          user: new Prisma8ModelDelegate(getTx, 'User'),
          category: new Prisma8ModelDelegate(getTx, 'Category'),
          tag: new Prisma8ModelDelegate(getTx, 'Tag'),
          resource: new Prisma8ModelDelegate(getTx, 'Resource'),
          collection: new Prisma8ModelDelegate(getTx, 'Collection'),
          collectionResource: new Prisma8ModelDelegate(
            getTx,
            'CollectionResource',
          ),
          savedResource: new Prisma8ModelDelegate(getTx, 'SavedResource'),
          passwordResetToken: new Prisma8ModelDelegate(
            getTx,
            'PasswordResetToken',
          ),
          githubAccount: new Prisma8ModelDelegate(getTx, 'GithubAccount'),
          githubOAuthState: new Prisma8ModelDelegate(getTx, 'GithubOAuthState'),
          accountDeletionRequest: new Prisma8ModelDelegate(
            getTx,
            'AccountDeletionRequest',
          ),
          accountDeletionRecovery: new Prisma8ModelDelegate(
            getTx,
            'AccountDeletionRecovery',
          ),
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
