import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { Pool } from 'pg';
import { getServerConfig } from '../config.js';
import { logger } from '../logger.js';
import * as schema from './schema/index.js';

export type AppDb = PgDatabase<PgQueryResultHKT, typeof schema>;
export type DbDriverKind = 'pglite' | 'postgres';

export interface DbHealthResult {
  ok: boolean;
  driver: DbDriverKind;
  serverVersion: string;
  latencyMs: number;
  appliedMigrations: number;
  error?: string;
}

export interface DatabaseHandle {
  readonly driver: DbDriverKind;
  readonly db: AppDb;
  readonly dataDir?: string;
  /** Execute raw SQL statements (used strictly inside server/db/ for migrations & advisory locks) */
  executeRaw: (sqlText: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  /** Execute raw multi-statement DDL script (used strictly inside server/db/migrate.ts) */
  execScript: (sqlText: string) => Promise<void>;
  /**
   * Executes a callback inside a database transaction under the least-privilege application role (cf_app).
   * On PGlite (which boots as superuser postgres), explicitly sets `SET LOCAL ROLE cf_app` so
   * append-only audit constraints and DDL blocks are enforced identically in local dev, tests, and production.
   */
  withAppTransaction: <T>(fn: (tx: AppDb) => Promise<T>) => Promise<T>;
  healthCheck: () => Promise<DbHealthResult>;
  close: () => Promise<void>;
}

export interface CreateDbOptions {
  databaseUrl?: string;
  dataDir?: string;
  memory?: boolean;
  poolMax?: number;
}

export async function createDatabaseHandle(options?: CreateDbOptions): Promise<DatabaseHandle> {
  const cfg = getServerConfig();
  const databaseUrl = options?.databaseUrl ?? cfg.databaseUrl;

  if (databaseUrl && !options?.memory) {
    const pool = new Pool({
      connectionString: databaseUrl,
      max: options?.poolMax ?? cfg.pgPoolMax,
      idleTimeoutMillis: cfg.pgIdleTimeoutMs,
      connectionTimeoutMillis: cfg.pgConnectTimeoutMs,
    });
    const db = drizzlePg(pool, { schema }) as unknown as AppDb;

    return {
      driver: 'postgres',
      db,
      executeRaw: async (sqlText, params) => {
        const res = await pool.query(sqlText, params);
        return { rows: res.rows as Record<string, unknown>[] };
      },
      execScript: async (sqlText) => {
        await pool.query(sqlText);
      },
      withAppTransaction: async (fn) => {
        return db.transaction(async (tx) => {
          if (process.env.TEST_ENFORCE_APP_ROLE === '1') {
            await tx.execute(sql`SET LOCAL ROLE cf_app`);
          }
          return fn(tx as unknown as AppDb);
        });
      },
      healthCheck: async () => {
        const started = Date.now();
        try {
          const ver = await pool.query<{ server_version: string }>('SHOW server_version');
          let appliedMigrations = 0;
          try {
            const mig = await pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM schema_migrations');
            appliedMigrations = Number(mig.rows[0]?.cnt ?? 0);
          } catch {
            appliedMigrations = 0;
          }
          return {
            ok: true,
            driver: 'postgres',
            serverVersion: ver.rows[0]?.server_version ?? 'unknown',
            latencyMs: Date.now() - started,
            appliedMigrations,
          };
        } catch (err) {
          return {
            ok: false,
            driver: 'postgres',
            serverVersion: 'unreachable',
            latencyMs: Date.now() - started,
            appliedMigrations: 0,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      },
      close: async () => {
        await pool.end();
      },
    };
  }

  // Embedded PostgreSQL 18.7 via PGlite 0.5.17
  const dataDir = options?.memory ? undefined : (options?.dataDir ?? cfg.dataDir);
  if (dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  await client.waitReady;
  const db = drizzlePglite(client, { schema }) as unknown as AppDb;

  logger.info({ driver: 'pglite', dataDir: dataDir ?? 'memory://' }, 'Embedded PostgreSQL 18 (PGlite) ready');

  return {
    driver: 'pglite',
    db,
    dataDir,
    executeRaw: async (sqlText, params) => {
      const res = await client.query(sqlText, params);
      return { rows: res.rows as Record<string, unknown>[] };
    },
    execScript: async (sqlText) => {
      await client.exec(sqlText);
    },
    withAppTransaction: async (fn) => {
      return db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE cf_app`);
        return fn(tx as unknown as AppDb);
      });
    },
    healthCheck: async () => {
      const started = Date.now();
      try {
        const ver = await client.query<{ server_version: string }>('SHOW server_version');
        let appliedMigrations = 0;
        try {
          const mig = await client.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM schema_migrations');
          appliedMigrations = Number(mig.rows[0]?.cnt ?? 0);
        } catch {
          appliedMigrations = 0;
        }
        return {
          ok: true,
          driver: 'pglite',
          serverVersion: ver.rows[0]?.server_version ?? 'unknown',
          latencyMs: Date.now() - started,
          appliedMigrations,
        };
      } catch (err) {
        return {
          ok: false,
          driver: 'pglite',
          serverVersion: 'unreachable',
          latencyMs: Date.now() - started,
          appliedMigrations: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    close: async () => {
      await client.close();
    },
  };
}
