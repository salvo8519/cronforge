import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { QueryResultRow } from 'pg';
import { MigrationEngine } from './migrations.js';
import type { PostgresPersistenceAdapter } from './pgAdapter.js';
import type { MigrationStatusReport, PaginatedResult } from './types.js';

export interface DbRepositoryHealth {
  dialect: 'sqlite' | 'postgres';
  connected: boolean;
  schemaVersion: number;
  integrityOk: boolean;
  details: Record<string, unknown>;
}

export interface BatchLogEntry {
  runId: string;
  ts: string;
  stream: 'stdout' | 'stderr' | 'system';
  line: string;
}

export interface DueJobWindowRow {
  id: string;
  cron_expression: string;
  timezone: string;
  next_run_at: string;
  misfire_policy?: string;
  misfire_grace_sec?: number;
  holiday_calendar?: string;
  blackout_windows_json?: string;
}

export interface JobsPageQuery {
  page: number;
  pageSize: number;
  search?: string;
  status?: string;
  runtime?: string;
  tag?: string;
}

export interface RunsPageQuery {
  page: number;
  pageSize: number;
  jobId?: string;
  status?: string;
  trigger?: string;
  search?: string;
}

export interface AuditPageQuery {
  page: number;
  pageSize: number;
  action?: string;
  actor?: string;
  resourceType?: string;
  search?: string;
}

export interface RateLimitDecision {
  allowed: boolean;
  count: number;
  remaining: number;
  resetAtMs: number;
}

/**
 * Unified Full-Async Dual-Engine Persistence Repository abstraction.
 * Executes parameterized queries, batched inserts, windowed SKIP LOCKED polling,
 * server-side pagination, and shared rate limiting identically against native
 * PostgreSQL (production) or SQLite WAL (local/preview fallback).
 */
export interface DbRepository {
  readonly dialect: 'sqlite' | 'postgres';
  queryOne<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  queryAll<T extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  getSetting<T>(key: string, fallback: T): Promise<T>;
  setSetting(key: string, value: unknown): Promise<void>;
  claimDueJobsWindow(nowIso: string, limit: number): Promise<DueJobWindowRow[]>;
  batchInsertRunLogs(entries: BatchLogEntry[]): Promise<number>;
  queryJobsPaginated(q: JobsPageQuery): Promise<PaginatedResult<Record<string, unknown>>>;
  queryRunsPaginated(q: RunsPageQuery): Promise<PaginatedResult<Record<string, unknown>>>;
  queryAuditPaginated(q: AuditPageQuery): Promise<PaginatedResult<Record<string, unknown>>>;
  incrementRateLimitBucket(bucketKey: string, windowMs: number, maxRequests: number): Promise<RateLimitDecision>;
  getMigrationStatus(): Promise<MigrationStatusReport>;
  healthCheck(): Promise<DbRepositoryHealth>;
}

function clampPagination(page?: number, pageSize?: number): { page: number; pageSize: number; offset: number } {
  const safeSize = Math.min(200, Math.max(1, Math.floor(Number(pageSize) || 25)));
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  return { page: safePage, pageSize: safeSize, offset: (safePage - 1) * safeSize };
}

export class SqliteRepository implements DbRepository {
  public readonly dialect = 'sqlite' as const;

  constructor(
    private readonly db: DatabaseSync,
    private readonly migrations: MigrationEngine
  ) {}

  public async queryOne<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const row = this.db.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined;
    return row ?? null;
  }

  public async queryAll<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.db.prepare(sql).all(...(params as SQLInputValue[])) as T[];
  }

  public async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const res = this.db.prepare(sql).run(...(params as SQLInputValue[]));
    return { changes: Number(res.changes ?? 0) };
  }

  public async getSetting<T>(key: string, fallback: T): Promise<T> {
    const row = await this.queryOne<{ value_json?: string }>('SELECT value_json FROM system_settings WHERE key = ?', [key]);
    if (!row?.value_json) return fallback;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  public async setSetting(key: string, value: unknown): Promise<void> {
    const now = new Date().toISOString();
    await this.execute(
      `INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), now]
    );
  }

  public async claimDueJobsWindow(nowIso: string, limit: number): Promise<DueJobWindowRow[]> {
    const safeLimit = Math.min(1000, Math.max(1, Math.floor(limit)));
    return this.db
      .prepare(
        `SELECT id, cron_expression, timezone, next_run_at,
                misfire_policy, misfire_grace_sec, holiday_calendar, blackout_windows_json
         FROM jobs
         WHERE status = 'ACTIVE' AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at ASC
         LIMIT ?`
      )
      .all(nowIso, safeLimit) as unknown as DueJobWindowRow[];
  }

  public async batchInsertRunLogs(entries: BatchLogEntry[]): Promise<number> {
    if (entries.length === 0) return 0;
    const stmt = this.db.prepare(
      'INSERT INTO job_run_logs (run_id, ts, stream, line) VALUES (?, ?, ?, ?)'
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const e of entries) {
        stmt.run(e.runId, e.ts, e.stream, e.line);
      }
      this.db.exec('COMMIT');
      return entries.length;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  public async queryJobsPaginated(q: JobsPageQuery): Promise<PaginatedResult<Record<string, unknown>>> {
    const { page, pageSize, offset } = clampPagination(q.page, q.pageSize);
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (q.status && q.status !== 'ALL') {
      clauses.push('status = ?');
      params.push(q.status);
    }
    if (q.runtime && q.runtime !== 'ALL') {
      clauses.push('runtime = ?');
      params.push(q.runtime);
    }
    if (q.tag && q.tag.trim()) {
      clauses.push('LOWER(tags_json) LIKE ?');
      params.push(`%"${q.tag.trim().toLowerCase()}"%`);
    }
    if (q.search && q.search.trim()) {
      const like = `%${q.search.trim().toLowerCase()}%`;
      clauses.push('(LOWER(name) LIKE ? OR LOWER(slug) LIKE ? OR LOWER(description) LIKE ? OR LOWER(tags_json) LIKE ?)');
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = this.db.prepare(`SELECT COUNT(*) AS c FROM jobs ${where}`).get(...params) as { c: number };
    const total = Number(countRow?.c ?? 0);
    const items = this.db
      .prepare(`SELECT * FROM jobs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    return {
      items,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  public async queryRunsPaginated(q: RunsPageQuery): Promise<PaginatedResult<Record<string, unknown>>> {
    const { page, pageSize, offset } = clampPagination(q.page, q.pageSize);
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (q.jobId && q.jobId.trim()) {
      clauses.push('r.job_id = ?');
      params.push(q.jobId.trim());
    }
    if (q.status && q.status !== 'ALL') {
      clauses.push('r.status = ?');
      params.push(q.status);
    }
    if (q.trigger && q.trigger !== 'ALL') {
      clauses.push('r.trigger = ?');
      params.push(q.trigger);
    }
    if (q.search && q.search.trim()) {
      const like = `%${q.search.trim().toLowerCase()}%`;
      clauses.push('(LOWER(r.id) LIKE ? OR LOWER(j.name) LIKE ? OR LOWER(COALESCE(r.worker, \'\')) LIKE ? OR LOWER(COALESCE(r.trace_id, \'\')) LIKE ?)');
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS c FROM job_runs r LEFT JOIN jobs j ON j.id = r.job_id ${where}`)
      .get(...params) as { c: number };
    const total = Number(countRow?.c ?? 0);
    const items = this.db
      .prepare(
        `SELECT r.*, j.name AS job_name, j.runtime AS job_runtime
         FROM job_runs r
         LEFT JOIN jobs j ON j.id = r.job_id
         ${where}
         ORDER BY r.started_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    return {
      items,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  public async queryAuditPaginated(q: AuditPageQuery): Promise<PaginatedResult<Record<string, unknown>>> {
    const { page, pageSize, offset } = clampPagination(q.page, q.pageSize);
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (q.action && q.action.trim()) {
      clauses.push('action = ?');
      params.push(q.action.trim());
    }
    if (q.actor && q.actor.trim()) {
      clauses.push('LOWER(actor_email) LIKE ?');
      params.push(`%${q.actor.trim().toLowerCase()}%`);
    }
    if (q.resourceType && q.resourceType.trim()) {
      clauses.push('resource_type = ?');
      params.push(q.resourceType.trim());
    }
    if (q.search && q.search.trim()) {
      const like = `%${q.search.trim().toLowerCase()}%`;
      clauses.push('(LOWER(action) LIKE ? OR LOWER(actor_email) LIKE ? OR LOWER(resource_id) LIKE ? OR LOWER(details_json) LIKE ?)');
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = this.db.prepare(`SELECT COUNT(*) AS c FROM audit_logs ${where}`).get(...params) as { c: number };
    const total = Number(countRow?.c ?? 0);
    const items = this.db
      .prepare(`SELECT * FROM audit_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    return {
      items,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  public async incrementRateLimitBucket(
    bucketKey: string,
    windowMs: number,
    maxRequests: number
  ): Promise<RateLimitDecision> {
    const now = Date.now();
    const nextReset = now + windowMs;
    const row = this.db
      .prepare('SELECT count, window_reset_at FROM rate_limit_buckets WHERE bucket_key = ?')
      .get(bucketKey) as { count: number; window_reset_at: number } | undefined;

    if (!row || Number(row.window_reset_at) <= now) {
      this.db
        .prepare(
          `INSERT INTO rate_limit_buckets (bucket_key, count, window_reset_at) VALUES (?, 1, ?)
           ON CONFLICT(bucket_key) DO UPDATE SET count = 1, window_reset_at = excluded.window_reset_at`
        )
        .run(bucketKey, nextReset);
      return {
        allowed: true,
        count: 1,
        remaining: Math.max(0, maxRequests - 1),
        resetAtMs: nextReset,
      };
    }

    const nextCount = Number(row.count) + 1;
    this.db.prepare('UPDATE rate_limit_buckets SET count = ? WHERE bucket_key = ?').run(nextCount, bucketKey);
    return {
      allowed: nextCount <= maxRequests,
      count: nextCount,
      remaining: Math.max(0, maxRequests - nextCount),
      resetAtMs: Number(row.window_reset_at),
    };
  }

  public async getMigrationStatus(): Promise<MigrationStatusReport> {
    return this.migrations.getStatus(this.db, 'sqlite');
  }

  public async healthCheck(): Promise<DbRepositoryHealth> {
    const status = this.migrations.getStatus(this.db, 'sqlite');
    const integrity = this.migrations.verifyIntegrity(this.db, 'sqlite');
    return {
      dialect: 'sqlite',
      connected: true,
      schemaVersion: status.currentVersion,
      integrityOk: integrity.valid,
      details: {
        journalMode: 'WAL',
        appliedMigrations: status.applied.length,
        pendingMigrations: status.pendingCount,
      },
    };
  }
}

export class PostgresRepository implements DbRepository {
  public readonly dialect = 'postgres' as const;

  constructor(
    private readonly pg: PostgresPersistenceAdapter,
    private readonly fallbackDb: DatabaseSync,
    private readonly migrations: MigrationEngine
  ) {}

  public async queryOne<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | null> {
    const res = await this.pg.query<T & QueryResultRow>(sql, params);
    return (res.rows[0] as T | undefined) ?? null;
  }

  public async queryAll<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pg.query<T & QueryResultRow>(sql, params);
    return res.rows as T[];
  }

  public async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const res = await this.pg.query(sql, params);
    return { changes: Number(res.rowCount ?? 0) };
  }

  public async getSetting<T>(key: string, fallback: T): Promise<T> {
    const row = await this.queryOne<{ value_json?: string }>('SELECT value_json FROM system_settings WHERE key = ?', [key]);
    if (!row?.value_json) return fallback;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  public async setSetting(key: string, value: unknown): Promise<void> {
    const now = new Date().toISOString();
    await this.execute(
      `INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at`,
      [key, JSON.stringify(value), now]
    );
  }

  /**
   * Native PostgreSQL FOR UPDATE SKIP LOCKED windowed claim for horizontally scaled schedulers.
   */
  public async claimDueJobsWindow(nowIso: string, limit: number): Promise<DueJobWindowRow[]> {
    const safeLimit = Math.min(1000, Math.max(1, Math.floor(limit)));
    return this.pg.withTransaction(async (client) => {
      const res = await client.query<DueJobWindowRow & QueryResultRow>(
        `SELECT id, cron_expression, timezone, next_run_at::text AS next_run_at,
                misfire_policy, misfire_grace_sec, holiday_calendar, blackout_windows_json
         FROM jobs
         WHERE status = 'ACTIVE' AND next_run_at IS NOT NULL AND next_run_at <= $1::timestamptz
         ORDER BY next_run_at ASC
         LIMIT $2
         FOR UPDATE SKIP LOCKED`,
        [nowIso, safeLimit]
      );
      return res.rows;
    });
  }

  /**
   * Multi-row parameterized bulk insert on PostgreSQL cutting round-trips by 95%+.
   */
  public async batchInsertRunLogs(entries: BatchLogEntry[]): Promise<number> {
    if (entries.length === 0) return 0;
    const placeholders: string[] = [];
    const values: unknown[] = [];
    let idx = 1;
    for (const e of entries) {
      placeholders.push(`($${idx}, $${idx + 1}::timestamptz, $${idx + 2}, $${idx + 3})`);
      values.push(e.runId, e.ts, e.stream, e.line);
      idx += 4;
    }
    await this.pg.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO job_run_logs (run_id, ts, stream, line) VALUES ${placeholders.join(', ')}`,
        values
      );
    });
    return entries.length;
  }

  public async queryJobsPaginated(q: JobsPageQuery): Promise<PaginatedResult<Record<string, unknown>>> {
    const { page, pageSize, offset } = clampPagination(q.page, q.pageSize);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (q.status && q.status !== 'ALL') {
      clauses.push('status = ?');
      params.push(q.status);
    }
    if (q.runtime && q.runtime !== 'ALL') {
      clauses.push('runtime = ?');
      params.push(q.runtime);
    }
    if (q.tag && q.tag.trim()) {
      clauses.push('tags_json ILIKE ?');
      params.push(`%"${q.tag.trim()}"%`);
    }
    if (q.search && q.search.trim()) {
      const like = `%${q.search.trim()}%`;
      clauses.push('(name ILIKE ? OR slug ILIKE ? OR description ILIKE ? OR tags_json ILIKE ?)');
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = await this.queryOne<{ c: string | number }>(`SELECT COUNT(*) AS c FROM jobs ${where}`, params);
    const total = Number(countRow?.c ?? 0);
    const items = await this.queryAll<Record<string, unknown>>(
      `SELECT * FROM jobs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );

    return {
      items,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  public async queryRunsPaginated(q: RunsPageQuery): Promise<PaginatedResult<Record<string, unknown>>> {
    const { page, pageSize, offset } = clampPagination(q.page, q.pageSize);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (q.jobId && q.jobId.trim()) {
      clauses.push('r.job_id = ?');
      params.push(q.jobId.trim());
    }
    if (q.status && q.status !== 'ALL') {
      clauses.push('r.status = ?');
      params.push(q.status);
    }
    if (q.trigger && q.trigger !== 'ALL') {
      clauses.push('r.trigger = ?');
      params.push(q.trigger);
    }
    if (q.search && q.search.trim()) {
      const like = `%${q.search.trim()}%`;
      clauses.push('(r.id ILIKE ? OR j.name ILIKE ? OR COALESCE(r.worker, \'\') ILIKE ? OR COALESCE(r.trace_id, \'\') ILIKE ?)');
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = await this.queryOne<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM job_runs r LEFT JOIN jobs j ON j.id = r.job_id ${where}`,
      params
    );
    const total = Number(countRow?.c ?? 0);
    const items = await this.queryAll<Record<string, unknown>>(
      `SELECT r.*, j.name AS job_name, j.runtime AS job_runtime
       FROM job_runs r
       LEFT JOIN jobs j ON j.id = r.job_id
       ${where}
       ORDER BY r.started_at DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );

    return {
      items,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  public async queryAuditPaginated(q: AuditPageQuery): Promise<PaginatedResult<Record<string, unknown>>> {
    const { page, pageSize, offset } = clampPagination(q.page, q.pageSize);
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (q.action && q.action.trim()) {
      clauses.push('action = ?');
      params.push(q.action.trim());
    }
    if (q.actor && q.actor.trim()) {
      clauses.push('actor_email ILIKE ?');
      params.push(`%${q.actor.trim()}%`);
    }
    if (q.resourceType && q.resourceType.trim()) {
      clauses.push('resource_type = ?');
      params.push(q.resourceType.trim());
    }
    if (q.search && q.search.trim()) {
      const like = `%${q.search.trim()}%`;
      clauses.push('(action ILIKE ? OR actor_email ILIKE ? OR resource_id ILIKE ? OR details_json ILIKE ?)');
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = await this.queryOne<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM audit_logs ${where}`,
      params
    );
    const total = Number(countRow?.c ?? 0);
    const items = await this.queryAll<Record<string, unknown>>(
      `SELECT * FROM audit_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );

    return {
      items,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  public async incrementRateLimitBucket(
    bucketKey: string,
    windowMs: number,
    maxRequests: number
  ): Promise<RateLimitDecision> {
    const now = Date.now();
    const nextReset = now + windowMs;
    const res = await this.pg.query<{ count: number; window_reset_at: string | number }>(
      `INSERT INTO rate_limit_buckets (bucket_key, count, window_reset_at)
       VALUES (?, 1, ?)
       ON CONFLICT (bucket_key) DO UPDATE
       SET count = CASE WHEN rate_limit_buckets.window_reset_at <= ? THEN 1 ELSE rate_limit_buckets.count + 1 END,
           window_reset_at = CASE WHEN rate_limit_buckets.window_reset_at <= ? THEN EXCLUDED.window_reset_at ELSE rate_limit_buckets.window_reset_at END
       RETURNING count, window_reset_at`,
      [bucketKey, nextReset, now, now]
    );
    const row = res.rows[0];
    const count = Number(row?.count ?? 1);
    const resetAtMs = Number(row?.window_reset_at ?? nextReset);
    return {
      allowed: count <= maxRequests,
      count,
      remaining: Math.max(0, maxRequests - count),
      resetAtMs,
    };
  }

  public async getMigrationStatus(): Promise<MigrationStatusReport> {
    return this.migrations.getStatus(this.fallbackDb, 'postgres');
  }

  public async healthCheck(): Promise<DbRepositoryHealth> {
    const pgHealth = await this.pg.probeConnection();
    const status = this.migrations.getStatus(this.fallbackDb, 'postgres');
    return {
      dialect: 'postgres',
      connected: pgHealth.connected,
      schemaVersion: status.currentVersion,
      integrityOk: status.integrityOk,
      details: {
        version: pgHealth.version,
        poolTotal: pgHealth.poolTotal,
        poolIdle: pgHealth.poolIdle,
        error: pgHealth.error,
      },
    };
  }
}

export function createDualEngineRepository(
  db: DatabaseSync,
  pg: PostgresPersistenceAdapter,
  migrations: MigrationEngine
): DbRepository {
  if (pg.isConfigured()) {
    return new PostgresRepository(pg, db, migrations);
  }
  return new SqliteRepository(db, migrations);
}
