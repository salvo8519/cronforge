import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getServerConfig } from './config.js';
import { getNextCronRuns } from './cron.js';
import { deriveVersionedKey, encryptAes256Gcm, hashPassword, sha256Hex } from './crypto.js';
import { createDatabaseHandle, type DatabaseHandle } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { createRepositories, type Repositories } from './db/repositories/index.js';
import { logger } from './logger.js';
import { buildSeedJobs, resolveSeedLocale, SEED_JOB_IDS, SEED_TEXT } from './seedCatalog.js';
import { ALL_PERMISSIONS, DEFAULT_SANDBOX_IMAGES, type Permission } from './types.js';
import { defaultDistributionConfig } from './version.js';

export { SEED_JOB_IDS } from './seedCatalog.js';

export interface KmsRuntimeConfig {
  masterKey: Buffer;
  isEphemeralDevKey: boolean;
}

export interface ControlPlaneDbOptions {
  /** Pre-created shared DatabaseHandle (used by test harness or multi-service composition) */
  dbHandle?: DatabaseHandle;
  databaseUrl?: string;
  dataDir?: string;
  memory?: boolean;
  masterKey?: string;
  migrateOnStart?: boolean;
  seed?: boolean;
}

function resolveMasterKey(overrideHex?: string, devKeyDir?: string): KmsRuntimeConfig {
  const envVal = overrideHex ?? process.env.CRONFORGE_MASTER_KEY?.trim();
  if (envVal) {
    if (/^[0-9a-fA-F]{64}$/.test(envVal)) {
      return { masterKey: Buffer.from(envVal, 'hex'), isEphemeralDevKey: false };
    }
    const asB64 = Buffer.from(envVal, 'base64');
    if (asB64.length === 32) {
      return { masterKey: asB64, isEphemeralDevKey: false };
    }
    return { masterKey: crypto.createHash('sha256').update(envVal, 'utf8').digest(), isEphemeralDevKey: false };
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('FATAL: CRONFORGE_MASTER_KEY is required in production (fail-closed KMS policy).');
  }

  // Persist the auto-generated development key alongside the local PGlite directory
  // so encrypted settings (e.g. Ed25519 keypair, Vault secrets) survive restarts.
  if (devKeyDir) {
    const keyFile = path.join(devKeyDir, '.dev-master-key');
    try {
      if (fs.existsSync(keyFile)) {
        const stored = fs.readFileSync(keyFile, 'utf8').trim();
        if (/^[0-9a-fA-F]{64}$/.test(stored)) {
          return { masterKey: Buffer.from(stored, 'hex'), isEphemeralDevKey: true };
        }
      }
      fs.mkdirSync(devKeyDir, { recursive: true });
      const generated = crypto.randomBytes(32);
      fs.writeFileSync(keyFile, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
      return { masterKey: generated, isEphemeralDevKey: true };
    } catch (err) {
      logger.warn(
        { reason: err instanceof Error ? err.message : String(err) },
        'Could not persist dev master key; falling back to ephemeral in-memory key'
      );
    }
  }

  return { masterKey: crypto.randomBytes(32), isEphemeralDevKey: true };
}

/**
 * Single-dialect PostgreSQL 18 data store facade.
 * Uses embedded PGlite 0.5.17 (PostgreSQL 18.7) when DATABASE_URL is unset,
 * or node-postgres against PostgreSQL 18 when DATABASE_URL is configured.
 * All application queries execute through typed Drizzle repositories under least-privilege role cf_app.
 */
export class ControlPlaneDb {
  public readonly handle: DatabaseHandle;
  public readonly repos: Repositories;
  public readonly kmsConfig: KmsRuntimeConfig;
  public readonly dialect = 'postgres' as const;
  private readonly ownsHandle: boolean;

  private constructor(handle: DatabaseHandle, kmsConfig: KmsRuntimeConfig, ownsHandle: boolean) {
    this.handle = handle;
    this.repos = createRepositories(handle);
    this.kmsConfig = kmsConfig;
    this.ownsHandle = ownsHandle;
  }

  public static async create(options?: ControlPlaneDbOptions): Promise<ControlPlaneDb> {
    const cfg = getServerConfig();
    const ownsHandle = !options?.dbHandle;
    const handle =
      options?.dbHandle ??
      (await createDatabaseHandle({
        databaseUrl: options?.databaseUrl,
        dataDir: options?.dataDir,
        memory: options?.memory,
      }));

    const devKeyDir = !options?.memory && handle.driver === 'pglite'
      ? (options?.dataDir ?? cfg.dataDir)
      : undefined;
    const kmsConfig = resolveMasterKey(options?.masterKey, devKeyDir);
    const store = new ControlPlaneDb(handle, kmsConfig, ownsHandle);

    // Always await migrations before serving traffic (fail-fast, advisory-locked)
    const shouldMigrate =
      options?.migrateOnStart !== undefined
        ? options.migrateOnStart
        : handle.driver === 'pglite' || cfg.migrateOnStart;

    if (shouldMigrate) {
      await runMigrations(handle);
    }

    if (options?.seed !== false) {
      await store.seedDefaults();
    }

    return store;
  }

  public async close(): Promise<void> {
    if (this.ownsHandle) {
      await this.handle.close();
    }
  }

  public async appendAudit(params: {
    actorId: string;
    actorEmail: string;
    action: string;
    resourceType: string;
    resourceId: string;
    details?: Record<string, unknown>;
    ipAddress?: string;
  }): Promise<{ id: number; recordHash: string }> {
    const row = await this.repos.security.appendAudit(params);
    return { id: row.id, recordHash: row.recordHash };
  }

  public async getSetting<T>(key: string, fallback: T): Promise<T> {
    return this.repos.operations.getSetting<T>(key, fallback);
  }

  public async setSetting(key: string, value: unknown): Promise<void> {
    await this.repos.operations.setSetting(key, value);
  }

  private async seedDefaults(): Promise<void> {
    const now = new Date();
    const seedLocale = resolveSeedLocale(process.env.CRONFORGE_SEED_LOCALE);
    const seedText = SEED_TEXT[seedLocale];

    // 1. Roles
    if ((await this.repos.identity.countRoles()) === 0) {
      const roleDefs: Array<{ id: string; name: string; description: string; perms: Permission[] }> = [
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
          perms: [
            'jobs:read',
            'runs:read',
            'dlq:read',
            'secrets:read',
            'webhooks:read',
            'apikeys:read',
            'users:read',
            'security:read',
            'audit:read',
          ],
        },
        {
          id: 'api_consumer',
          name: 'API Consumer',
          description: 'Programmatic access to trigger jobs and inspect execution statuses.',
          perms: ['jobs:read', 'jobs:run', 'runs:read'],
        },
      ];

      for (const r of roleDefs) {
        await this.repos.identity.createRole({
          id: r.id,
          name: r.name,
          description: r.description,
          permissionsJson: JSON.stringify(r.perms),
          isSystem: 1,
        });
      }
    }

    // 2. KMS key v1
    if ((await this.repos.security.countKmsKeys()) === 0) {
      const saltHex = crypto.randomBytes(16).toString('hex');
      await this.repos.security.insertInitialKmsKey(1, saltHex, now);
    }

    // 3. Seed Users (passwords set dynamically from env or non-prod random secret, never hardcoded)
    if ((await this.repos.identity.countUsers()) === 0) {
      const initialAdminPwd = process.env.CRONFORGE_INITIAL_ADMIN_PASSWORD || crypto.randomBytes(16).toString('base64url');
      const seedUsers = [
        { id: 'usr_admin', email: 'admin@cronforge.io', fullName: 'Elena Rossi', roleId: 'platform_admin', pwd: initialAdminPwd },
        { id: 'usr_operator', email: 'operator@cronforge.io', fullName: 'Marco Bianchi', roleId: 'job_operator', pwd: crypto.randomBytes(16).toString('base64url') },
        { id: 'usr_auditor', email: 'auditor@cronforge.io', fullName: 'Giulia Conti', roleId: 'auditor', pwd: crypto.randomBytes(16).toString('base64url') },
      ];
      for (const u of seedUsers) {
        await this.repos.identity.createUser({
          id: u.id,
          email: u.email,
          fullName: u.fullName,
          passwordHash: hashPassword(u.pwd),
          roleId: u.roleId,
          active: 1,
          createdAt: now,
        });
      }
    }

    // 4. Default System Settings
    if (!(await this.repos.operations.hasSetting('scheduler'))) {
      await this.setSetting('scheduler', { enabled: true, pollIntervalSec: 10 });
    }
    if (!(await this.repos.operations.hasSetting('oidc'))) {
      await this.setSetting('oidc', {
        enabled: false,
        issuerUrl: 'https://idp.enterprise.example/realms/platform',
        clientId: 'cronforge-control-plane',
        jwksUri: 'https://idp.enterprise.example/realms/platform/protocol/openid-connect/certs',
        pkceEnforced: true,
        roleClaim: 'groups',
      });
    }
    if (!(await this.repos.operations.hasSetting('worker_queue'))) {
      await this.setSetting('worker_queue', {
        mode: process.env.EXECUTION_BACKEND === 'rust' ? 'rust-runner' : 'local-node',
        agentTransport: 'auto',
        natsEnabled: false,
        natsUrl: process.env.NATS_URL || 'nats://nats-jetstream.internal:4222',
        streamName: 'CRONFORGE_JOBS',
        maxConcurrentJobs: 8,
      });
    }
    if (!(await this.repos.operations.hasSetting('sandbox_policy'))) {
      await this.setSetting('sandbox_policy', {
        defaultIsolation: 'local',
        defaultImages: { ...DEFAULT_SANDBOX_IMAGES },
        defaultMemoryMb: 256,
        defaultCpuLimit: 0.5,
        defaultNetworkMode: 'none',
        allowFallbackToLocal: true,
      });
    }
    if (!(await this.repos.operations.hasSetting('distribution'))) {
      await this.setSetting('distribution', defaultDistributionConfig());
    }

    // Allowlisted export staging mount
    if ((await this.repos.security.countAllowedMounts()) === 0) {
      try {
        fs.mkdirSync('/tmp/cronforge-exports', { recursive: true, mode: 0o755 });
      } catch (err) {
        logger.debug({ err }, 'Could not pre-create /tmp/cronforge-exports directory');
      }
      await this.repos.security.createAllowedMount({
        id: 'mnt_demo_exports',
        name: 'Workspace Export Staging',
        hostPath: '/tmp/cronforge-exports',
        containerPath: '/mnt/exports',
        accessMode: 'rw',
        description: seedText.mountDescription,
        enabled: 1,
        createdBy: 'admin@cronforge.io',
        createdAt: now,
      });
    }

    // 5. Seed cross-industry business automation library
    if ((await this.repos.jobs.countJobs()) === 0) {
      const seedJobs = buildSeedJobs(seedLocale);
      for (const j of seedJobs) {
        const nextRunIso =
          j.status === 'ACTIVE'
            ? (getNextCronRuns(j.cronExpression, 1, j.timezone, now, {
                holidayCalendar: j.holidayCalendar,
                blackoutWindows: j.blackoutWindows,
              })[0] ?? null)
            : null;

        await this.repos.jobs.createJob({
          id: j.id,
          name: j.name,
          slug: j.slug,
          description: j.description,
          tagsJson: JSON.stringify(j.tags),
          runtime: j.runtime,
          status: j.status,
          cronExpression: j.cronExpression,
          timezone: j.timezone,
          workingDir: null,
          timeoutSeconds: j.timeoutSeconds,
          maxRetries: j.maxRetries,
          retryBackoffSec: j.retryBackoffSec,
          concurrencyPolicy: j.concurrencyPolicy,
          misfirePolicy: j.misfirePolicy,
          misfireGraceSec: j.misfireGraceSec,
          holidayCalendar: j.holidayCalendar,
          blackoutWindowsJson: JSON.stringify(j.blackoutWindows),
          expectedExitCode: j.expectedExitCode,
          secretKeysJson: JSON.stringify(j.secretKeys),
          allowedMountIdsJson: JSON.stringify(j.allowedMountIds ?? []),
          currentVersion: 1,
          scriptBody: j.scriptBody,
          nextRunAt: nextRunIso ? new Date(nextRunIso) : null,
          lastRunAt: null,
          lastRunStatus: null,
          avgDurationMs: 0,
          createdAt: now,
          updatedAt: now,
        });

        await this.repos.jobs.insertJobVersion({
          id: `ver_${j.id}_1`,
          jobId: j.id,
          version: 1,
          scriptBody: j.scriptBody,
          scriptSha256: sha256Hex(j.scriptBody),
          changeNote: seedText.initialVersionNote,
          createdBy: 'admin@cronforge.io',
          createdAt: now,
        });
      }

      // Seed one historical successful run and one failed DLQ run
      const runOkId = 'run_seed_health_01';
      const runOkStart = new Date(Date.now() - 12 * 60_000);
      const runOkEnd = new Date(runOkStart.getTime() + 184);
      await this.repos.jobs.createRun({
        id: runOkId,
        jobId: SEED_JOB_IDS.healthCheck,
        version: 1,
        trigger: 'CRON',
        status: 'SUCCESS',
        dryRun: 0,
        exitCode: 0,
        durationMs: 184,
        worker: 'local-node-worker',
        pid: null,
        attempt: 1,
        maxAttempts: 2,
        errorMessage: null,
        envOverridesJson: '{}',
        startedAt: runOkStart,
        finishedAt: runOkEnd,
      });
      await this.repos.jobs.updateJob(SEED_JOB_IDS.healthCheck, {
        lastRunAt: runOkEnd,
        lastRunStatus: 'SUCCESS',
        avgDurationMs: 184,
      });
      await this.repos.jobs.batchInsertLogLines([
        { runId: runOkId, ts: runOkStart.toISOString(), stream: 'stdout', line: seedText.seedRuns.monitorStart },
        { runId: runOkId, ts: runOkEnd.toISOString(), stream: 'stdout', line: seedText.seedRuns.monitorDone },
      ]);

      const runFailId = 'run_seed_dlq_01';
      const runFailStart = new Date(Date.now() - 35 * 60_000);
      const runFailEnd = new Date(runFailStart.getTime() + 96);
      await this.repos.jobs.createRun({
        id: runFailId,
        jobId: SEED_JOB_IDS.apiSync,
        version: 1,
        trigger: 'CRON',
        status: 'FAILED',
        dryRun: 0,
        exitCode: 1,
        durationMs: 96,
        worker: 'local-node-worker',
        pid: null,
        attempt: 1,
        maxAttempts: 2,
        errorMessage: seedText.seedRuns.apiSyncFailure,
        envOverridesJson: '{}',
        startedAt: runFailStart,
        finishedAt: runFailEnd,
      });
      await this.repos.jobs.updateJob(SEED_JOB_IDS.apiSync, {
        lastRunAt: runFailEnd,
        lastRunStatus: 'FAILED',
        avgDurationMs: 96,
      });
      await this.repos.jobs.batchInsertLogLines([
        {
          runId: runFailId,
          ts: runFailStart.toISOString(),
          stream: 'stderr',
          line: `[API Sync] ${seedText.seedRuns.apiSyncFailure}.`,
        },
      ]);
      await this.repos.jobs.insertDlq({
        id: 'dlq_seed_01',
        runId: runFailId,
        jobId: SEED_JOB_IDS.apiSync,
        exitCode: 1,
        errorCode: 'HTTP_503',
        errorSummary: seedText.seedRuns.apiSyncFailure,
        envOverridesJson: '{}',
        replayed: 0,
        createdAt: runFailEnd,
      });
    }

    // 6. Seed Vault Secrets
    const activeKms = await this.repos.security.getActiveKmsKey();
    if ((await this.repos.security.countSecrets()) === 0 && activeKms) {
      const key = deriveVersionedKey(this.kmsConfig.masterKey, activeKms.version, activeKms.saltHex);
      const seedSecrets = [
        { id: 'sec_app_env', keyName: 'APP_ENV', scope: 'global', jobId: null, description: 'Target runtime environment identifier', value: 'production-eu-west' },
        { id: 'sec_monitor_token', keyName: 'MONITOR_API_SECRET', scope: 'global', jobId: null, description: 'Redacted monitoring token for health checks', value: 'cf_mon_demo_9f8a7b6c5d4e' },
        { id: 'sec_bucket_token', keyName: 'BACKUP_BUCKET_TOKEN', scope: 'global', jobId: null, description: 'Object storage token for nightly snapshots', value: 'cf_bkt_demo_1a2b3c4d5e6f' },
      ];
      for (const s of seedSecrets) {
        await this.repos.security.upsertSecret({
          id: s.id,
          keyName: s.keyName,
          scope: s.scope,
          jobId: s.jobId,
          description: s.description,
          ciphertext: encryptAes256Gcm(s.value, key, activeKms.version),
          kmsKeyVersion: activeKms.version,
          createdBy: 'admin@cronforge.io',
          updatedAt: now,
        });
      }
    }

    // 7. Seed initial Audit entry
    if ((await this.repos.security.countAuditLogs()) === 0) {
      await this.appendAudit({
        actorId: 'system',
        actorEmail: 'system@cronforge.io',
        action: 'SYSTEM_BOOTSTRAP',
        resourceType: 'control_plane',
        resourceId: 'cronforge',
        details: { dialect: 'postgres', driver: this.handle.driver, kmsVersion: activeKms?.version ?? 1 },
      });
    }
  }
}
