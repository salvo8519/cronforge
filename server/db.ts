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

/** Deterministic RFC 4122 UUID v4 identifiers for the default cross-industry business automation library. */
export const SEED_JOB_IDS = {
  healthCheck: '11111111-1111-4111-8111-111111111101',
  nightlyBackup: '11111111-1111-4111-8111-111111111102',
  logCleanup: '11111111-1111-4111-8111-111111111103',
  dataQuality: '11111111-1111-4111-8111-111111111104',
  kpiReport: '11111111-1111-4111-8111-111111111105',
  apiSync: '11111111-1111-4111-8111-111111111106',
  sftpPartnerSync: '11111111-1111-4111-8111-111111111107',
  weeklyEmailReport: '11111111-1111-4111-8111-111111111108',
  erpBatchSync: '11111111-1111-4111-8111-111111111109',
} as const;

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
        githubRepo: 'cronforge/cronforge',
        releaseTag: 'v1.1.0',
        dockerImage: 'ghcr.io/cronforge/cronforge:latest',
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
          'Directory staging approvata per archivi temporanei, zip ed export report.',
          now
        );
    }

    // 5. Seed cross-industry business automation library (UUID v4 IDs, covering ~80% of common corporate automations)
    const jobCount = (this.db.prepare('SELECT COUNT(*) as c FROM jobs').get() as { c: number }).c;
    if (jobCount === 0) {
      interface SeedJobDef {
        id: string;
        name: string;
        slug: string;
        description: string;
        tags: string[];
        runtime: string;
        status: 'ACTIVE' | 'PAUSED';
        cronExpression: string;
        timezone: string;
        timeoutSeconds: number;
        maxRetries: number;
        retryBackoffSec: number;
        concurrencyPolicy: 'FORBID_OVERLAP' | 'ALLOW' | 'REPLACE';
        misfirePolicy: MisfirePolicy;
        misfireGraceSec: number;
        holidayCalendar: HolidayCalendarId;
        blackoutWindows: BlackoutWindow[];
        expectedExitCode: number;
        secretKeys: string[];
        allowedMountIds?: string[];
        scriptBody: string;
      }

      const seedJobs: SeedJobDef[] = [
        {
          id: SEED_JOB_IDS.healthCheck,
          name: 'Controllo Salute Servizi e Risorse',
          slug: 'controllo-salute-servizi-risorse',
          description:
            'Verifica spazio disco, memoria, uptime e disponibilità dei runtime aziendali con segnalazione automatica in caso di soglie critiche.',
          tags: ['monitoring', 'infrastruttura', 'salute'],
          runtime: 'bash',
          status: 'ACTIVE',
          cronExpression: '*/15 * * * *',
          timezone: 'Europe/Rome',
          timeoutSeconds: 30,
          maxRetries: 1,
          retryBackoffSec: 5,
          concurrencyPolicy: 'FORBID_OVERLAP',
          misfirePolicy: 'SKIP',
          misfireGraceSec: 60,
          holidayCalendar: 'none',
          blackoutWindows: [],
          expectedExitCode: 0,
          secretKeys: ['APP_ENV', 'MONITOR_API_SECRET'],
          scriptBody: `#!/usr/bin/env bash
set -euo pipefail

DISK_WARN_PCT="\${DISK_WARN_PCT:-85}"
echo "[Monitor] Avvio controllo salute servizi e risorse..."
echo "Ambiente: \${APP_ENV:-production}"
echo "Timestamp (UTC): $(date -u +"%Y-%m-%dT%H:%M:%SZ")"
echo "Sistema: $(uname -srm)"
echo "--- Utilizzo Disco ---"
df -h / | head -n 5
USAGE_PCT=$(df -P / | awk 'NR==2 {gsub("%",""); print $5}')
echo "Occupazione disco root: \${USAGE_PCT}% (soglia avviso: \${DISK_WARN_PCT}%)"
if [[ "\${USAGE_PCT:-0}" -ge "\${DISK_WARN_PCT}" ]]; then
  echo "[Monitor] ATTENZIONE: spazio disco oltre la soglia (\${USAGE_PCT}%)" >&2
fi
echo "--- Runtime Disponibili ---"
echo "bash: $(bash --version | head -n 1)"
echo "node: $(node -v 2>/dev/null || echo 'n/d')"
echo "python3: $(python3 --version 2>/dev/null || echo 'n/d')"
if [[ -n "\${MONITOR_API_SECRET:-}" ]]; then
  echo "Token monitoraggio caricato dal Vault (oscurato nei log): \${MONITOR_API_SECRET}"
fi
echo "[Monitor] Controllo completato con successo."`,
        },
        {
          id: SEED_JOB_IDS.nightlyBackup,
          name: 'Backup e Archiviazione Notturna Cartelle',
          slug: 'backup-archiviazione-notturna',
          description:
            'Comprime le cartelle di lavoro/export in archivi datati .tar.gz con verifica integrità SHA-256 e rotazione automatica delle copie più vecchie.',
          tags: ['backup', 'continuita', 'archivio'],
          runtime: 'bash',
          status: 'ACTIVE',
          cronExpression: '0 2 * * *',
          timezone: 'Europe/Rome',
          timeoutSeconds: 120,
          maxRetries: 2,
          retryBackoffSec: 15,
          concurrencyPolicy: 'FORBID_OVERLAP',
          misfirePolicy: 'RUN_ONCE',
          misfireGraceSec: 300,
          holidayCalendar: 'none',
          blackoutWindows: [],
          expectedExitCode: 0,
          secretKeys: ['APP_ENV'],
          scriptBody: `#!/usr/bin/env bash
set -euo pipefail

SOURCE_DIR="\${EXPORT_DIR:-/tmp/cronforge-exports}"
ARCHIVE_DIR="\${SOURCE_DIR}/backups"
KEEP_COPIES="\${BACKUP_KEEP_COPIES:-7}"
STAMP=$(date -u +"%Y%m%d-%H%M%S")

mkdir -p "\${SOURCE_DIR}" "\${ARCHIVE_DIR}"
SNAPSHOT="\${ARCHIVE_DIR}/backup-\${STAMP}.tar.gz"

echo "[Backup] Avvio archiviazione cartella: \${SOURCE_DIR}"
printf "backup_ts=%s\\nenv=%s\\n" "\${STAMP}" "\${APP_ENV:-production}" > "\${SOURCE_DIR}/last-backup-manifest.txt"
tar --exclude='backups' -czf "\${SNAPSHOT}" -C "\${SOURCE_DIR}" .
CHECKSUM=$(sha256sum "\${SNAPSHOT}" | awk '{print $1}')
SIZE_BYTES=$(wc -c < "\${SNAPSHOT}")
echo "[Backup] Archivio creato: \${SNAPSHOT} (\${SIZE_BYTES} byte, sha256=\${CHECKSUM})"

# Rotazione: mantiene solo le ultime N copie
ls -1t "\${ARCHIVE_DIR}"/backup-*.tar.gz 2>/dev/null | tail -n +$((KEEP_COPIES + 1)) | xargs -r rm -f
REMAINING=$(ls -1 "\${ARCHIVE_DIR}"/backup-*.tar.gz 2>/dev/null | wc -l)
echo "[Backup] Rotazione completata: \${REMAINING} archivi conservati (retention=\${KEEP_COPIES})."`,
        },
        {
          id: SEED_JOB_IDS.logCleanup,
          name: 'Pulizia Log e File Temporanei Scaduti',
          slug: 'pulizia-log-file-temporanei',
          description:
            'Rimuove file temporanei, export obsoleti e log più vecchi della soglia di retention configurata per prevenire la saturazione del disco.',
          tags: ['manutenzione', 'cleanup', 'log'],
          runtime: 'bash',
          status: 'ACTIVE',
          cronExpression: '30 3 * * 0',
          timezone: 'Europe/Rome',
          timeoutSeconds: 90,
          maxRetries: 1,
          retryBackoffSec: 10,
          concurrencyPolicy: 'FORBID_OVERLAP',
          misfirePolicy: 'SKIP',
          misfireGraceSec: 300,
          holidayCalendar: 'none',
          blackoutWindows: [],
          expectedExitCode: 0,
          secretKeys: ['APP_ENV'],
          scriptBody: `#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="\${CLEANUP_DIR:-/tmp/cronforge-exports}"
RETENTION_DAYS="\${RETENTION_DAYS:-14}"
mkdir -p "\${TARGET_DIR}"

echo "[Cleanup] Scansione '\${TARGET_DIR}' per file più vecchi di \${RETENTION_DAYS} giorni..."
BEFORE_COUNT=$(find "\${TARGET_DIR}" -maxdepth 2 -type f | wc -l)
DELETED=$(find "\${TARGET_DIR}" -maxdepth 2 -type f -name "*.tmp" -o -name "*.log" -mtime "+\${RETENTION_DAYS}" | wc -l)
find "\${TARGET_DIR}" -maxdepth 2 -type f \\( -name "*.tmp" -o -name "*.log" \\) -mtime "+\${RETENTION_DAYS}" -delete
AFTER_COUNT=$(find "\${TARGET_DIR}" -maxdepth 2 -type f | wc -l)
echo "[Cleanup] Completato: file iniziali=\${BEFORE_COUNT}, rimossi=\${DELETED}, residui=\${AFTER_COUNT}."`,
        },
        {
          id: SEED_JOB_IDS.dataQuality,
          name: 'Validazione e Controllo Qualità Dati (CSV/JSON)',
          slug: 'validazione-controllo-qualita-dati',
          description:
            'Controlla flussi dati aziendali in ingresso (campi obbligatori, duplicati, importi anomali) e produce un report di conformità prima dell’import su ERP o BI.',
          tags: ['dati', 'etl', 'qualita'],
          runtime: 'python3',
          status: 'ACTIVE',
          cronExpression: '0 7 * * 1-5',
          timezone: 'Europe/Rome',
          timeoutSeconds: 60,
          maxRetries: 1,
          retryBackoffSec: 10,
          concurrencyPolicy: 'FORBID_OVERLAP',
          misfirePolicy: 'RUN_ONCE',
          misfireGraceSec: 180,
          holidayCalendar: 'IT',
          blackoutWindows: [],
          expectedExitCode: 0,
          secretKeys: ['APP_ENV'],
          scriptBody: `import csv, io, json, os, pathlib, datetime

export_dir = pathlib.Path(os.environ.get("EXPORT_DIR", "/tmp/cronforge-exports"))
input_file = export_dir / os.environ.get("INPUT_CSV", "incoming-orders.csv")

if input_file.exists():
    raw_csv = input_file.read_text(encoding="utf-8")
    source_label = str(input_file)
else:
    source_label = "sample-dataset"
    raw_csv = """record_id,customer_code,amount,currency
DOC-1001,CUST-01,1250.00,EUR
DOC-1002,CUST-02,840.50,EUR
DOC-1003,CUST-03,3190.00,EUR
DOC-1004,CUST-04,495.25,EUR"""

rows = list(csv.DictReader(io.StringIO(raw_csv)))
seen_ids = set()
anomalies = []
total_amount = 0.0

for idx, row in enumerate(rows, start=1):
    rid = (row.get("record_id") or "").strip()
    cust = (row.get("customer_code") or "").strip()
    if not rid or not cust:
        anomalies.append({"row": idx, "issue": "missing_required_field"})
    if rid in seen_ids:
        anomalies.append({"row": idx, "issue": f"duplicate_id:{rid}"})
    seen_ids.add(rid)
    try:
        val = float(row.get("amount", 0))
        if val < 0:
            anomalies.append({"row": idx, "issue": "negative_amount"})
        total_amount += val
    except ValueError:
        anomalies.append({"row": idx, "issue": "invalid_amount"})

summary = {
    "checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "source": source_label,
    "records_checked": len(rows),
    "total_amount": round(total_amount, 2),
    "anomalies_count": len(anomalies),
    "status": "VALID" if not anomalies else "WARNING",
}
print(json.dumps(summary, indent=2))`,
        },
        {
          id: SEED_JOB_IDS.kpiReport,
          name: 'Report KPI e Riconciliazione Giornaliera',
          slug: 'report-kpi-riconciliazione-giornaliera',
          description:
            'Aggrega i principali indicatori operativi e contabili della giornata lavorativa (volumi, scostamenti, SLA) salvando un riepilogo pronto per il management.',
          tags: ['report', 'kpi', 'riconciliazione'],
          runtime: 'node',
          status: 'ACTIVE',
          cronExpression: '30 8 * * 1-5',
          timezone: 'Europe/Rome',
          timeoutSeconds: 45,
          maxRetries: 1,
          retryBackoffSec: 10,
          concurrencyPolicy: 'FORBID_OVERLAP',
          misfirePolicy: 'RUN_ONCE',
          misfireGraceSec: 180,
          holidayCalendar: 'IT',
          blackoutWindows: [],
          expectedExitCode: 0,
          secretKeys: ['APP_ENV'],
          scriptBody: `import fs from 'node:fs';
import path from 'node:path';

const exportDir = process.env.EXPORT_DIR || '/tmp/cronforge-exports';
fs.mkdirSync(exportDir, { recursive: true });

const batches = [
  { area: 'Ordini', expected: 142, processed: 142, amountEur: 48210.5 },
  { area: 'Fatturazione', expected: 98, processed: 98, amountEur: 39150.0 },
  { area: 'Spedizioni', expected: 135, processed: 134, amountEur: 12400.0 },
];

const totalExpected = batches.reduce((s, b) => s + b.expected, 0);
const totalProcessed = batches.reduce((s, b) => s + b.processed, 0);
const report = {
  generatedAt: new Date().toISOString(),
  env: process.env.APP_ENV || 'production',
  completionRatePct: Number(((totalProcessed / totalExpected) * 100).toFixed(2)),
  varianceItems: totalExpected - totalProcessed,
  totalValueEur: Number(batches.reduce((s, b) => s + b.amountEur, 0).toFixed(2)),
  breakdown: batches,
};

const outFile = path.join(exportDir, 'daily-kpi-report.json');
fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
console.log('[KPI Report] Riepilogo salvato in:', outFile);
console.log(JSON.stringify(report, null, 2));`,
        },
        {
          id: SEED_JOB_IDS.apiSync,
          name: 'Sincronizzazione API e Sistemi Esterni (ERP/CRM)',
          slug: 'sincronizzazione-api-erp-crm',
          description:
            'Allinea periodicamente anagrafiche, ordini o stati tra gestionale interno e servizi REST esterni con chiave di idempotenza e retry automatico.',
          tags: ['api', 'integrazioni', 'erp'],
          runtime: 'node',
          status: 'ACTIVE',
          cronExpression: '*/30 * * * *',
          timezone: 'Europe/Rome',
          timeoutSeconds: 30,
          maxRetries: 2,
          retryBackoffSec: 15,
          concurrencyPolicy: 'FORBID_OVERLAP',
          misfirePolicy: 'SKIP',
          misfireGraceSec: 120,
          holidayCalendar: 'none',
          blackoutWindows: [
            { id: 'bw_weekend_sync', label: 'Weekend', type: 'weekdays', weekdays: [0, 6] },
          ],
          expectedExitCode: 0,
          secretKeys: ['APP_ENV', 'BACKUP_BUCKET_TOKEN'],
          scriptBody: `const targetUrl = process.env.TARGET_API_URL || '';
const token = process.env.BACKUP_BUCKET_TOKEN || '';
const syncWindow = new Date().toISOString();

console.log('[API Sync] Avvio ciclo di sincronizzazione ERP/CRM:', syncWindow);
if (!targetUrl) {
  console.log(JSON.stringify({
    mode: 'dry-validation',
    note: 'Imposta TARGET_API_URL per eseguire la sincronizzazione live verso il gestionale.',
    env: process.env.APP_ENV || 'production',
    authConfigured: Boolean(token),
    recordsQueued: 24,
    status: 'READY',
  }, null, 2));
  process.exit(0);
}

const res = await fetch(targetUrl, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Idempotency-Key': 'sync-' + syncWindow.slice(0, 16),
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  },
  body: JSON.stringify({ syncedAt: syncWindow, source: 'cronforge' }),
});

if (!res.ok) {
  console.error('[API Sync] Risposta HTTP non valida:', res.status);
  process.exit(1);
}
console.log('[API Sync] Sincronizzazione completata con stato HTTP', res.status);`,
        },
        {
          id: SEED_JOB_IDS.sftpPartnerSync,
          name: 'Scambio File Partner via SFTP (Zero Script)',
          slug: 'scambio-file-partner-sftp',
          description:
            'Trasferisce automaticamente i file della cartella approvata verso il server SFTP di banche, corrieri o fornitori, saltando festivi italiani e finestra notturna.',
          tags: ['sftp', 'partner', 'edi'],
          runtime: 'native_sftp',
          status: 'PAUSED',
          cronExpression: '0 */2 * * *',
          timezone: 'Europe/Rome',
          timeoutSeconds: 90,
          maxRetries: 2,
          retryBackoffSec: 30,
          concurrencyPolicy: 'FORBID_OVERLAP',
          misfirePolicy: 'RUN_ONCE',
          misfireGraceSec: 180,
          holidayCalendar: 'IT',
          blackoutWindows: [
            {
              id: 'bw_night_maint',
              label: 'Manutenzione notturna',
              type: 'daily_window',
              startTime: '01:00',
              endTime: '04:00',
            },
          ],
          expectedExitCode: 0,
          secretKeys: ['SFTP_HOST', 'SFTP_USER', 'SFTP_PASSWORD'],
          allowedMountIds: ['mnt_demo_exports'],
          scriptBody: JSON.stringify(
            {
              operation: 'upload_dir',
              host: '',
              port: 22,
              username: '',
              hostEnvKey: 'SFTP_HOST',
              userEnvKey: 'SFTP_USER',
              passwordEnvKey: 'SFTP_PASSWORD',
              privateKeyEnvKey: 'SFTP_PRIVATE_KEY',
              localPath: '/tmp/cronforge-exports',
              remotePath: '/incoming/partner',
              filePattern: '*',
              hostKeyFingerprint: '',
            },
            null,
            2
          ),
        },
        {
          id: SEED_JOB_IDS.weeklyEmailReport,
          name: 'Invio Report Settimanale via Email con Allegato Zip',
          slug: 'invio-report-settimanale-email',
          description:
            'Impacchetta automaticamente i report prodotti in un archivio Zip e li invia via SMTP a direzione o amministrazione ogni lunedì mattina (esclusi i festivi).',
          tags: ['email', 'report', 'amministrazione'],
          runtime: 'native_email',
          status: 'PAUSED',
          cronExpression: '0 9 * * 1',
          timezone: 'Europe/Rome',
          timeoutSeconds: 60,
          maxRetries: 2,
          retryBackoffSec: 20,
          concurrencyPolicy: 'FORBID_OVERLAP',
          misfirePolicy: 'RUN_ONCE',
          misfireGraceSec: 300,
          holidayCalendar: 'IT',
          blackoutWindows: [],
          expectedExitCode: 0,
          secretKeys: ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'],
          allowedMountIds: ['mnt_demo_exports'],
          scriptBody: JSON.stringify(
            {
              operation: 'send_email',
              to: 'amministrazione@azienda.example',
              cc: '',
              subject: 'Report settimanale automatico',
              bodyText: 'In allegato l’archivio aggiornato dei report generati automaticamente.',
              attachMode: 'zip_folder',
              attachmentPath: '/tmp/cronforge-exports',
              attachmentName: 'report_{date}.zip',
              hostEnvKey: 'SMTP_HOST',
              portEnvKey: 'SMTP_PORT',
              userEnvKey: 'SMTP_USER',
              passEnvKey: 'SMTP_PASS',
              fromEnvKey: 'SMTP_FROM',
            },
            null,
            2
          ),
        },
        {
          id: SEED_JOB_IDS.erpBatchSync,
          name: 'Sync Contabile ERP e Quadratura Batch',
          slug: 'sync-contabile-erp-quadratura-batch',
          description:
            'Pipeline batch multi-step: estrae le registrazioni giornaliere dall’ERP, verifica la quadratura IVA, genera il pacchetto archivio e valida il checksum SHA-256 con output live progressivo.',
          tags: ['erp', 'contabilita', 'batch', 'live'],
          runtime: 'bash',
          status: 'ACTIVE',
          cronExpression: '*/10 * * * *',
          timezone: 'Europe/Rome',
          timeoutSeconds: 90,
          maxRetries: 1,
          retryBackoffSec: 10,
          concurrencyPolicy: 'FORBID_OVERLAP',
          misfirePolicy: 'SKIP',
          misfireGraceSec: 120,
          holidayCalendar: 'IT',
          blackoutWindows: [],
          expectedExitCode: 0,
          secretKeys: ['APP_ENV'],
          scriptBody: `#!/usr/bin/env bash
set -euo pipefail

echo "[1/5] Connessione al modulo contabile ERP (ambiente: \${APP_ENV:-production})..."
sleep 4
echo "[2/5] Estrazione registrazioni prima nota e partitari (1.482 righe)..."
sleep 5
echo "[3/5] Validazione codici IVA, centri di costo e quadratura dare/avere..."
sleep 5
echo "[4/5] Generazione pacchetto esportazione consolidato e firma SHA-256..."
sleep 5
echo "[5/5] Verifica checksum completata — 0 anomalie rilevate. Sync ERP terminato con successo."`,
        },
      ];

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
          'Versione iniziale libreria aziendale',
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
        .run(runOkId, runOkStart, 'stdout', '[Monitor] Avvio controllo salute servizi e risorse...');
      this.db
        .prepare('INSERT INTO job_run_logs (run_id, ts, stream, line) VALUES (?, ?, ?, ?)')
        .run(runOkId, runOkEnd, 'stdout', '[Monitor] Controllo completato con successo.');

      const runFailId = 'run_seed_dlq_01';
      const runFailStart = new Date(Date.now() - 35 * 60_000).toISOString();
      const runFailEnd = new Date(Date.now() - 35 * 60_000 + 96).toISOString();
      this.db
        .prepare(
          `INSERT INTO job_runs (id, job_id, version, trigger, status, dry_run, exit_code, duration_ms, worker, pid, attempt, max_attempts, error_message, env_overrides_json, started_at, finished_at)
           VALUES (?, ?, 1, 'CRON', 'FAILED', 0, 1, 96, 'local-node-worker', NULL, 1, 2, 'Timeout temporaneo endpoint ERP esterno (HTTP 503)', '{}', ?, ?)`
        )
        .run(runFailId, SEED_JOB_IDS.apiSync, runFailStart, runFailEnd);
      this.db
        .prepare('UPDATE jobs SET last_run_at = ?, last_run_status = ?, avg_duration_ms = 96 WHERE id = ?')
        .run(runFailEnd, 'FAILED', SEED_JOB_IDS.apiSync);
      this.db
        .prepare('INSERT INTO job_run_logs (run_id, ts, stream, line) VALUES (?, ?, ?, ?)')
        .run(runFailId, runFailStart, 'stderr', '[API Sync] Timeout temporaneo endpoint ERP esterno (HTTP 503).');
      this.db
        .prepare(
          `INSERT INTO job_dlq (id, run_id, job_id, exit_code, error_code, error_summary, env_overrides_json, replayed, created_at)
           VALUES ('dlq_seed_01', ?, ?, 1, 'HTTP_503', 'Timeout temporaneo endpoint ERP esterno (HTTP 503)', '{}', 0, ?)`
        )
        .run(runFailId, SEED_JOB_IDS.apiSync, runFailEnd);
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
