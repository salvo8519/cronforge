import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '../logger.js';
import { createDatabaseHandle, type DatabaseHandle } from './client.js';

const MIGRATION_ADVISORY_LOCK_KEY = 88420100;
const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export interface MigrationFile {
  version: number;
  name: string;
  filePath: string;
  sql: string;
  checksumSha256: string;
}

export interface MigrationRunResult {
  applied: Array<{ version: number; name: string; executionMs: number }>;
  skipped: number;
  currentVersion: number;
  driver: 'pglite' | 'postgres';
}

export function loadMigrationFiles(dir = MIGRATIONS_DIR): MigrationFile[] {
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort((a, b) => a.localeCompare(b));

  return files.map((fileName) => {
    const version = Number(fileName.split('_')[0]);
    const filePath = path.join(dir, fileName);
    const sqlContent = fs.readFileSync(filePath, 'utf8');
    const checksumSha256 = crypto.createHash('sha256').update(sqlContent, 'utf8').digest('hex');
    return {
      version,
      name: fileName.replace(/\.sql$/, ''),
      filePath,
      sql: sqlContent,
      checksumSha256,
    };
  });
}

export async function runMigrations(
  handle: DatabaseHandle,
  options?: { migrationsDir?: string }
): Promise<MigrationRunResult> {
  const files = loadMigrationFiles(options?.migrationsDir);

  await handle.executeRaw('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
  try {
    await handle.execScript(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum_sha256 TEXT NOT NULL,
        dialect TEXT NOT NULL DEFAULT 'postgres',
        execution_ms INTEGER NOT NULL DEFAULT 0,
        applied_at TIMESTAMPTZ NOT NULL
      );
    `);

    const existingRes = await handle.executeRaw(
      'SELECT version, name, checksum_sha256 FROM schema_migrations ORDER BY version ASC'
    );
    const existingByVersion = new Map(
      existingRes.rows.map((r) => [
        Number(r.version),
        { name: String(r.name), checksumSha256: String(r.checksum_sha256) },
      ])
    );

    const applied: Array<{ version: number; name: string; executionMs: number }> = [];
    let skipped = 0;

    for (const file of files) {
      const existing = existingByVersion.get(file.version);
      if (existing) {
        if (existing.checksumSha256 !== file.checksumSha256) {
          throw new Error(
            `Migration checksum drift detected for v${file.version} (${file.name}): expected ${file.checksumSha256.slice(0, 12)}, found ${existing.checksumSha256.slice(0, 12)}`
          );
        }
        skipped += 1;
        continue;
      }

      const started = Date.now();
      await handle.executeRaw('BEGIN');
      try {
        // Split Drizzle statement-breakpoints cleanly if present
        const statements = file.sql
          .split('--> statement-breakpoint')
          .map((s) => s.trim())
          .filter((s) => s.length > 0);

        for (const stmt of statements) {
          await handle.execScript(stmt);
        }

        const executionMs = Math.max(1, Date.now() - started);
        await handle.executeRaw(
          `INSERT INTO schema_migrations (version, name, checksum_sha256, dialect, execution_ms, applied_at)
           VALUES ($1, $2, $3, 'postgres', $4, $5::timestamptz)`,
          [file.version, file.name, file.checksumSha256, executionMs, new Date().toISOString()]
        );
        await handle.executeRaw('COMMIT');
        applied.push({ version: file.version, name: file.name, executionMs });
      } catch (err) {
        await handle.executeRaw('ROLLBACK').catch((rollbackErr) => {
          logger.warn({ err: rollbackErr, migration: file.name }, 'Migration ROLLBACK failed');
        });
        throw err;
      }
    }

    const latestRes = await handle.executeRaw('SELECT COALESCE(MAX(version), 0) AS current_version FROM schema_migrations');
    const currentVersion = Number(latestRes.rows[0]?.current_version ?? 0);

    return {
      applied,
      skipped,
      currentVersion,
      driver: handle.driver,
    };
  } finally {
    await handle.executeRaw('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]).catch((unlockErr) => {
      logger.debug({ err: unlockErr }, 'Advisory unlock on migration completion failed');
    });
  }
}

// Direct CLI entrypoint: npm run db:migrate
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const adminUrl = process.env.DATABASE_ADMIN_URL?.trim() || process.env.DATABASE_URL?.trim();
  createDatabaseHandle({ databaseUrl: adminUrl })
    .then(async (handle) => {
      try {
        const result = await runMigrations(handle);
        logger.info(
          {
            driver: result.driver,
            appliedCount: result.applied.length,
            skippedCount: result.skipped,
            currentVersion: result.currentVersion,
          },
          'PostgreSQL 18 migrations completed'
        );
        console.log(
          `[db:migrate] driver=${result.driver} applied=${result.applied.length} skipped=${result.skipped} version=${result.currentVersion}`
        );
      } finally {
        await handle.close();
      }
    })
    .catch((err) => {
      logger.fatal({ err }, 'PostgreSQL 18 migration failed');
      console.error('[db:migrate] FATAL:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
