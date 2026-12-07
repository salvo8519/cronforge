import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  computeAuditRecordHash,
  deriveVersionedKey,
  encryptAes256Gcm,
  hashPassword,
  sha256Hex,
} from './crypto.js';
import { getNextCronRuns } from './cron.js';
import {
  ALL_PERMISSIONS,
  type BlackoutWindow,
  type HolidayCalendarId,
  type MisfirePolicy,
  type Permission,
} from './types.js';
import { MigrationEngine } from './migrations.js';
import { PostgresPersistenceAdapter } from './pgAdapter.js';
import { createDualEngineRepository, type DbRepository } from './repository.js';
import { buildSeedJobs, resolveSeedLocale, SEED_JOB_IDS, SEED_TEXT } from './seedCatalog.js';

export { SEED_JOB_IDS } from './seedCatalog.js';

export interface DatabaseAdapter {
  dialect: 'sqlite' | 'postgres';
  raw: DatabaseSync;
  pg: PostgresPersistenceAdapter;
  close(): void;
}

export interface KmsRuntimeConfig {
  masterKey: Buffer;
  isEphemeralDevKey: boolean;
}

function resolveMasterKey(overrideHex?: string): KmsRuntimeConfig {
  const envVal = overrideHex ?? process.env.CRONFORGE_MASTER_KEY?.trim();
  if (envVal) {
    if (/^[0-9a-fA-F]{64}$/.test(envVal)) {
      return { masterKey: Buffer.from(envVal, 'hex'), isEphemeralDevKey: false };
    }
    const asB64 = Buffer.from(envVal, 'base64');
    if (asB64.length === 32) {
      return { masterKey: asB64, isEphemeralDevKey: false };
    }
    // Derive deterministic 32-byte key via SHA-256 if passphrase provided
    return { masterKey: crypto.createHash('sha256').update(envVal, 'utf8').digest(), isEphemeralDevKey: false };
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('FATAL: CRONFORGE_MASTER_KEY is required in production (fail-closed KMS policy).');
  }

  // Non-production preview/test: in-memory ephemeral 32-byte key (never hardcoded or written to disk)
  return { masterKey: crypto.randomBytes(32), isEphemeralDevKey: true };
}

export class ControlPlaneDb {
  public readonly adapter: DatabaseAdapter;
  public readonly db: DatabaseSync;
  public readonly pgAdapter: PostgresPersistenceAdapter;
  public readonly migrations: MigrationEngine;
  public readonly repository: DbRepository;
  public readonly kmsConfig: KmsRuntimeConfig;
  private txDepth = 0;

  constructor(dbPath?: string, masterKeyOverride?: string) {
    const resolvedPath = dbPath ?? process.env.CRONFORGE_DB_PATH ?? process.env.DB_PATH ?? './data/cronforge.db';
    if (resolvedPath !== ':memory:') {
      const dir = path.dirname(path.resolve(resolvedPath));
      fs.mkdirSync(dir, { recursive: true });
    }
    const openSqlite = (): DatabaseSync => {
      const conn = new DatabaseSync(resolvedPath);
      conn.exec('PRAGMA journal_mode = WAL;');
      conn.exec('PRAGMA foreign_keys = ON;');
      conn.exec('PRAGMA busy_timeout = 5000;');
      return conn;
    };

    let raw: DatabaseSync;
    try {
      raw = openSqlite();
    } catch (err) {
      const code = (err as { errcode?: number; code?: string })?.errcode;
      const msg = err instanceof Error ? err.message : '';
      const isMalformed = code === 11 || msg.includes('malformed') || msg.includes('not a database');
      if (resolvedPath !== ':memory:' && isMalformed && process.env.NODE_ENV !== 'production') {
        const abs = path.resolve(resolvedPath);
        const quarantineSuffix = `.corrupt-${Date.now()}`;
        for (const ext of ['', '-wal', '-shm']) {
          const target = `${abs}${ext}`;
          if (fs.existsSync(target)) {
            try {
              fs.renameSync(target, `${target}${quarantineSuffix}`);
            } catch {
              try {
                fs.rmSync(target, { force: true });
              } catch {
                // ignore
              }
            }
          }
        }
        console.warn(`[CronForge DB] Detected malformed dev SQLite file; quarantined and recreating clean DB at ${resolvedPath}`);
        raw = openSqlite();
      } else {
        throw err;
      }
    }

    const pgUrl = process.env.DATABASE_URL?.trim() || null;
    this.pgAdapter = new PostgresPersistenceAdapter(pgUrl);
    this.migrations = new MigrationEngine();
    this.db = raw;
    this.adapter = {
      dialect: this.pgAdapter.isConfigured() ? 'postgres' : 'sqlite',
      raw,
      pg: this.pgAdapter,
      close: () => {
        void this.pgAdapter.close();
        raw.close();
      },
    };
    this.repository = createDualEngineRepository(raw, this.pgAdapter, this.migrations);
    this.kmsConfig = resolveMasterKey(masterKeyOverride);

    this.migrate();
    this.seedDefaults();
  }

  /**
   * Executes a synchronous unit of work inside an immediate write-locked SQLite transaction,
   * automatically using SAVEPOINTs if invoked inside an outer transaction.
   */
  public runInImmediateTransaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      const spName = `cf_sp_${this.txDepth}_${crypto.randomBytes(3).toString('hex')}`;
      this.db.exec(`SAVEPOINT ${spName}`);
      this.txDepth += 1;
      try {
        const result = fn();
        this.txDepth -= 1;
        this.db.exec(`RELEASE SAVEPOINT ${spName}`);
        return result;
      } catch (err) {
        this.txDepth -= 1;
        this.db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
        this.db.exec(`RELEASE SAVEPOINT ${spName}`);
        throw err;
      }
    }

    this.db.exec('BEGIN IMMEDIATE');
    this.txDepth = 1;
    try {
      const result = fn();
      this.txDepth = 0;
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.txDepth = 0;
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error if transaction already aborted
      }
      throw err;
    }
  }

  private migrate(): void {
    this.migrations.applyPendingSqlite(this.db);
    if (this.pgAdapter.isConfigured()) {
      void this.migrations.applyPendingPostgres(this.pgAdapter).catch(() => {
        // Non-blocking PG bootstrap on startup; probed cleanly via /api/v1/security/cluster
      });
    }
  }

  public appendAudit(params: {
    actorId: string;
    actorEmail: string;
    action: string;
    resourceType: string;
    resourceId: string;
    details?: Record<string, unknown>;
    ipAddress?: string;
  }): { id: number; recordHash: string } {
    return this.runInImmediateTransaction(() => {
      const ts = new Date().toISOString();
      const detailsJson = JSON.stringify(params.details ?? {});
      const ipAddress = params.ipAddress ?? '127.0.0.1';
      const last = this.db
        .prepare('SELECT record_hash FROM audit_logs ORDER BY id DESC LIMIT 1')
        .get() as { record_hash?: string } | undefined;
      const prevHash = last?.record_hash ?? 'GENESIS_00000000000000000000000000000000000000000000000000000000';
      const recordHash = computeAuditRecordHash(prevHash, {
        ts,
        actorId: params.actorId,
        actorEmail: params.actorEmail,
        action: params.action,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        detailsJson,
        ipAddress,
      });
      const res = this.db
        .prepare(
          `INSERT INTO audit_logs (ts, actor_id, actor_email, action, resource_type, resource_id, details_json, ip_address, prev_hash, record_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          ts,
          params.actorId,
          params.actorEmail,
          params.action,
          params.resourceType,
          params.resourceId,
          detailsJson,
          ipAddress,
          prevHash,
          recordHash
        );
      return { id: Number(res.lastInsertRowid), recordHash };
    });
  }

  public getSetting<T>(key: string, fallback: T): T {
    const row = this.db
      .prepare('SELECT value_json FROM system_settings WHERE key = ?')
      .get(key) as { value_json?: string } | undefined;
    if (!row?.value_json) return fallback;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  public setSetting(key: string, value: unknown): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), now);
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();
    const seedLocale = resolveSeedLocale(process.env.CRONFORGE_SEED_LOCALE);
    const seedText = SEED_TEXT[seedLocale];

    // 1. Roles
    const roleCount = (this.db.prepare('SELECT COUNT(*) as c FROM roles').get() as { c: number }).c;
    if (roleCount === 0) {
      const roles: Array<{ id: string; name: string; description: string; perms: Permission[] }> = [
        {
          id: 'platform_admin',
          name: 'Platform Admin',
          description: 'Full access to jobs, vault secrets, KMS rotation, RBAC, backups, and audit chain.',
          perms: [...ALL_PERMISSIONS],
        },
        {
          id: 'job_operator',
          name: 'Job Operator',
          description: 'Create, edit, schedule, execute, kill jobs, replay DLQ, and manage webhooks.',
          perms: [
            'jobs:read',
            'jobs:write',
            'jobs:run',
            'runs:read',
            'runs:kill',
            'dlq:read',
            'dlq:replay',
            'secrets:read',
            'webhooks:read',
            'webhooks:write',
            'audit:read',
          ],
        },
        {
          id: 'script_author',
          name: 'Script Author',
          description: 'Author and version scripts, execute dry-runs and manual runs, view run logs.',
          perms: ['jobs:read', 'jobs:write', 'jobs:run', 'runs:read', 'dlq:read'],
        },
        {
          id: 'auditor',
          name: 'Security Auditor',
          description: 'Read-only access to jobs, execution logs, security posture, and cryptographic audit chain.',
          perms: ['jobs:read', 'runs:read', 'dlq:read', 'secrets:read', 'webhooks:read', 'apikeys:read', 'users:read', 'security:read', 'audit:read'],
        },
        {
          id: 'api_consumer',
          name: 'API Consumer',
          description: 'Programmatic access to trigger jobs and inspect execution statuses.',
          perms: ['jobs:read', 'jobs:run', 'runs:read'],
        },
      ];

      const stmt = this.db.prepare(
        'INSERT INTO roles (id, name, description, permissions_json, is_system) VALUES (?, ?, ?, ?, 1)'
      );
      for (const r of roles) {
        stmt.run(r.id, r.name, r.description, JSON.stringify(r.perms));
      }
    }

    // 2. KMS key v1
    const kmsCount = (this.db.prepare('SELECT COUNT(*) as c FROM kms_keys').get() as { c: number }).c;
    if (kmsCount === 0) {
      const saltHex = crypto.randomBytes(16).toString('hex');
      this.db
        .prepare('INSERT INTO kms_keys (version, salt_hex, status, created_at) VALUES (1, ?, ?, ?)')
        .run(saltHex, 'ACTIVE', now);
    }

    // 3. Seed Users (passwords set dynamically from env or non-prod demo passwords, never plaintext)
    const userCount = (this.db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
    if (userCount === 0) {
      const initialAdminPwd = process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD || crypto.randomBytes(16).toString('base64url');
      const users = [
        { id: 'usr_admin', email: 'admin@cronforge.io', fullName: 'Elena Rossi', roleId: 'platform_admin', pwd: initialAdminPwd },
        { id: 'usr_operator', email: 'operator@cronforge.io', fullName: 'Marco Bianchi', roleId: 'job_operator', pwd: crypto.randomBytes(16).toString('base64url') },
        { id: 'usr_auditor', email: 'auditor@cronforge.io', fullName: 'Giulia Conti', roleId: 'auditor', pwd: crypto.randomBytes(16).toString('base64url') },
      ];
      const stmt = this.db.prepare(
        'INSERT INTO users (id, email, full_name, password_hash, role_id, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
      );
      for (const u of users) {
        stmt.run(u.id, u.email, u.fullName, hashPassword(u.pwd), u.roleId, now);
      }
    }

    // 4. Default System Settings
    if (!this.db.prepare('SELECT 1 FROM system_settings WHERE key = ?').get('scheduler')) {
      this.setSetting('scheduler', { enabled: true, pollIntervalSec: 10 });
    }
    if (!this.db.prepare('SELECT 1 FROM system_settings WHERE key = ?').get('oidc')) {
      this.setSetting('oidc', {
        enabled: false,
        issuerUrl: 'https://idp.enterprise.example/realms/platform',
        clientId: 'cronforge-control-plane',
        jwksUri: 'https://idp.enterprise.example/realms/platform/protocol/openid-connect/certs',
        pkceEnforced: true,
        roleClaim: 'groups',
      });
    }
    if (!this.db.prepare('SELECT 1 FROM system_settings WHERE key = ?').get('worker_queue')) {
      this.setSetting('worker_queue', {
        mode: process.env.EXECUTION_BACKEND === 'rust' ? 'rust-runner' : 'local-node',
        agentTransport: 'auto',
        natsEnabled: false,
        natsUrl: process.env.NATS_URL || 'nats://nats-jetstream.internal:4222',
        streamName: 'CRONFORGE_JOBS',
        maxConcurrentJobs: 8,
      });
    }
    if (!this.db.prepare('SELECT 1 FROM system_settings WHERE key = ?').get('sandbox_policy')) {
      this.setSetting('sandbox_policy', {
        defaultIsolation: 'local',
        defaultImages: {
          bash: 'alpine:3.20',
          python3: 'python:3.12-slim',
          node: 'node:22-slim',
          powershell: 'mcr.microsoft.com/powershell:lts-alpine-3.20',
        },
        defaultMemoryMb: 256,
        defaultCpuLimit: 0.5,
        defaultNetworkMode: 'none',
        allowFallbackToLocal: true,
      });
    }
    if (!this.db.prepare('SELECT 1 FROM system_settings WHERE key = ?').get('distribution')) {
      this.setSetting('distribution', {
        githubRepo: 'salvo8519/cronforge',
        releaseTag: 'v1.1.0',
        dockerImage: 'ghcr.io/salvo8519/cronforge:latest',
        defaultControlPlanePort: 3000,
        defaultInstallMode: 'full',
      });
    }

    // Seed one safe allowlisted export folder for immediate preview/sandbox testing
    const mountCount = (this.db.prepare('SELECT COUNT(*) as c FROM allowed_mounts').get() as { c: number }).c;
    if (mountCount === 0) {
      try {
        fs.mkdirSync('/tmp/cronforge-exports', { recursive: true, mode: 0o755 });
      } catch {
        // ignore if restricted
      }
      this.db
        .prepare(
          `INSERT INTO allowed_mounts (id, name, host_path, container_path, access_mode, description, enabled, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 'admin@cronforge.io', ?)`
        )
        .run(
          'mnt_demo_exports',
          'Workspace Export Staging',
          '/tmp/cronforge-exports',
          '/mnt/exports',
          'rw',
          seedText.mountDescription,
          now
        );
    }

    // 5. Seed cross-industry business automation library (UUID v4 IDs, covering ~80% of common corporate automations)
    const jobCount = (this.db.prepare('SELECT COUNT(*) as c FROM jobs').get() as { c: number }).c;
    if (jobCount === 0) {
      const seedJobs = buildSeedJobs(seedLocale);

      const insertJob = this.db.prepare(`
        INSERT INTO jobs (
          id, name, slug, description, tags_json, runtime, status, cron_expression, timezone,
          working_dir, timeout_seconds, max_retries, retry_backoff_sec, concurrency_policy,
          misfire_policy, misfire_grace_sec, holiday_calendar, blackout_windows_json,
          expected_exit_code, secret_keys_json, allowed_mount_ids_json, current_version, script_body, next_run_at,
          last_run_at, last_run_status, avg_duration_ms, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertVer = this.db.prepare(`
        INSERT INTO job_versions (id, job_id, version, script_body, script_sha256, change_note, created_by, created_at)
        VALUES (?, ?, 1, ?, ?, ?, 'admin@cronforge.io', ?)
      `);

      for (const j of seedJobs) {
        const nextRun =
          j.status === 'ACTIVE'
            ? (getNextCronRuns(j.cronExpression, 1, j.timezone, new Date(), {
                holidayCalendar: j.holidayCalendar,
                blackoutWindows: j.blackoutWindows,
              })[0] ?? null)
            : null;
        insertJob.run(
          j.id,
          j.name,
          j.slug,
          j.description,
          JSON.stringify(j.tags),
          j.runtime,
          j.status,
          j.cronExpression,
          j.timezone,
          j.timeoutSeconds,
          j.maxRetries,
          j.retryBackoffSec,
          j.concurrencyPolicy,
          j.misfirePolicy,
          j.misfireGraceSec,
          j.holidayCalendar,
          JSON.stringify(j.blackoutWindows),
          j.expectedExitCode,
          JSON.stringify(j.secretKeys),
          JSON.stringify(j.allowedMountIds ?? []),
          j.scriptBody,
          nextRun,
          null,
          null,
          0,
          now,
          now
        );
        insertVer.run(
          `ver_${j.id}_1`,
          j.id,
          j.scriptBody,
          sha256Hex(j.scriptBody),
          seedText.initialVersionNote,
          now
        );
      }

      // Seed one historical successful run and one failed DLQ run so Dashboard, Runs & Failure Queue are immediately informative
      const runOkId = 'run_seed_health_01';
      const runOkStart = new Date(Date.now() - 12 * 60_000).toISOString();
      const runOkEnd = new Date(Date.now() - 12 * 60_000 + 184).toISOString();
      this.db
        .prepare(
          `INSERT INTO job_runs (id, job_id, version, trigger, status, dry_run, exit_code, duration_ms, worker, pid, attempt, max_attempts, error_message, env_overrides_json, started_at, finished_at)
           VALUES (?, ?, 1, 'CRON', 'SUCCESS', 0, 0, 184, 'local-node-worker', NULL, 1, 2, NULL, '{}', ?, ?)`
        )
        .run(runOkId, SEED_JOB_IDS.healthCheck, runOkStart, runOkEnd);
      this.db
        .prepare('UPDATE jobs SET last_run_at = ?, last_run_status = ?, avg_duration_ms = 184 WHERE id = ?')
        .run(runOkEnd, 'SUCCESS', SEED_JOB_IDS.healthCheck);
      this.db
        .prepare('INSERT INTO job_run_logs (run_id, ts, stream, line) VALUES (?, ?, ?, ?)')
        .run(runOkId, runOkStart, 'stdout', seedText.seedRuns.monitorStart);
      this.db
        .prepare('INSERT INTO job_run_logs (run_id, ts, stream, line) VALUES (?, ?, ?, ?)')
        .run(runOkId, runOkEnd, 'stdout', seedText.seedRuns.monitorDone);

      const runFailId = 'run_seed_dlq_01';
      const runFailStart = new Date(Date.now() - 35 * 60_000).toISOString();
      const runFailEnd = new Date(Date.now() - 35 * 60_000 + 96).toISOString();
      this.db
        .prepare(
          `INSERT INTO job_runs (id, job_id, version, trigger, status, dry_run, exit_code, duration_ms, worker, pid, attempt, max_attempts, error_message, env_overrides_json, started_at, finished_at)
           VALUES (?, ?, 1, 'CRON', 'FAILED', 0, 1, 96, 'local-node-worker', NULL, 1, 2, ?, '{}', ?, ?)`
        )
        .run(runFailId, SEED_JOB_IDS.apiSync, seedText.seedRuns.apiSyncFailure, runFailStart, runFailEnd);
      this.db
        .prepare('UPDATE jobs SET last_run_at = ?, last_run_status = ?, avg_duration_ms = 96 WHERE id = ?')
        .run(runFailEnd, 'FAILED', SEED_JOB_IDS.apiSync);
      this.db
        .prepare('INSERT INTO job_run_logs (run_id, ts, stream, line) VALUES (?, ?, ?, ?)')
        .run(runFailId, runFailStart, 'stderr', `[API Sync] ${seedText.seedRuns.apiSyncFailure}.`);
      this.db
        .prepare(
          `INSERT INTO job_dlq (id, run_id, job_id, exit_code, error_code, error_summary, env_overrides_json, replayed, created_at)
           VALUES ('dlq_seed_01', ?, ?, 1, 'HTTP_503', ?, '{}', 0, ?)`
        )
        .run(runFailId, SEED_JOB_IDS.apiSync, seedText.seedRuns.apiSyncFailure, runFailEnd);
    }

    // 6. Seed Vault Secrets (encrypted with active KMS key v1; refresh if dev ephemeral key changed)
    const activeKms = this.db
      .prepare('SELECT version, salt_hex FROM kms_keys WHERE status = ? ORDER BY version DESC LIMIT 1')
      .get('ACTIVE') as { version: number; salt_hex: string };

    const secretCount = (this.db.prepare('SELECT COUNT(*) as c FROM secrets_vault').get() as { c: number }).c;
    if (secretCount === 0 && activeKms) {
      const key = deriveVersionedKey(this.kmsConfig.masterKey, activeKms.version, activeKms.salt_hex);
      const seedSecrets = [
        { id: 'sec_app_env', keyName: 'APP_ENV', scope: 'global', jobId: null, description: 'Target runtime environment identifier', value: 'production-eu-west' },
        { id: 'sec_monitor_token', keyName: 'MONITOR_API_SECRET', scope: 'global', jobId: null, description: 'Redacted monitoring token for health checks', value: 'cf_mon_demo_9f8a7b6c5d4e' },
        { id: 'sec_bucket_token', keyName: 'BACKUP_BUCKET_TOKEN', scope: 'global', jobId: null, description: 'Object storage token for nightly snapshots', value: 'cf_bkt_demo_1a2b3c4d5e6f' },
      ];
      const stmt = this.db.prepare(
        `INSERT INTO secrets_vault (id, key_name, scope, job_id, description, ciphertext, kms_key_version, created_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'admin@cronforge.io', ?)`
      );
      for (const s of seedSecrets) {
        stmt.run(s.id, s.keyName, s.scope, s.jobId, s.description, encryptAes256Gcm(s.value, key, activeKms.version), activeKms.version, now);
      }
    }

    // 7. Seed initial Audit entry
    const auditCount = (this.db.prepare('SELECT COUNT(*) as c FROM audit_logs').get() as { c: number }).c;
    if (auditCount === 0) {
      this.appendAudit({
        actorId: 'system',
        actorEmail: 'system@cronforge.io',
        action: 'SYSTEM_BOOTSTRAP',
        resourceType: 'control_plane',
        resourceId: 'cronforge',
        details: { dialect: 'sqlite-wal', kmsVersion: activeKms?.version ?? 1 },
      });
    }
  }
}
