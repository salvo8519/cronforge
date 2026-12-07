import crypto from 'node:crypto';
import { sha256Hex } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import type { KmsService } from './kms.js';

export interface BackupSummary {
  id: string;
  label: string;
  checksumSha256: string;
  kmsKeyVersion: number;
  sizeBytes: number;
  createdBy: string;
  createdAt: string;
}

export interface BackupRestoreResult {
  backupId: string;
  restoredAt: string;
  checksumSha256: string;
  counts: {
    jobs: number;
    jobVersions: number;
    jobDependencies: number;
    secrets: number;
    webhooks: number;
    allowedMounts: number;
    settings: number;
  };
}

interface SnapshotPayload {
  schemaVersion: string;
  createdAt: string;
  jobs?: Array<Record<string, unknown>>;
  jobVersions?: Array<Record<string, unknown>>;
  jobDependencies?: Array<Record<string, unknown>>;
  secretsVault?: Array<Record<string, unknown>>;
  webhooks?: Array<Record<string, unknown>>;
  roles?: Array<Record<string, unknown>>;
  systemSettings?: Array<Record<string, unknown>>;
  allowedMounts?: Array<Record<string, unknown>>;
}

export class BackupService {
  constructor(
    private readonly store: ControlPlaneDb,
    private readonly kms: KmsService
  ) {}

  public listBackups(): BackupSummary[] {
    const rows = this.store.db
      .prepare(
        'SELECT id, label, checksum_sha256, kms_key_version, size_bytes, created_by, created_at FROM backups ORDER BY created_at DESC'
      )
      .all() as Array<{
      id: string;
      label: string;
      checksum_sha256: string;
      kms_key_version: number;
      size_bytes: number;
      created_by: string;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      checksumSha256: r.checksum_sha256,
      kmsKeyVersion: r.kms_key_version,
      sizeBytes: r.size_bytes,
      createdBy: r.created_by,
      createdAt: r.created_at,
    }));
  }

  public createSnapshot(label: string, actor: { id: string; email: string; ip?: string }): BackupSummary {
    const id = `bkp_${crypto.randomBytes(8).toString('hex')}`;
    const createdAt = new Date().toISOString();

    const snapshot: SnapshotPayload = {
      schemaVersion: '1.1',
      createdAt,
      jobs: this.store.db.prepare('SELECT * FROM jobs').all() as Array<Record<string, unknown>>,
      jobVersions: this.store.db.prepare('SELECT * FROM job_versions').all() as Array<Record<string, unknown>>,
      jobDependencies: this.store.db.prepare('SELECT * FROM job_dependencies').all() as Array<Record<string, unknown>>,
      secretsVault: this.store.db.prepare('SELECT * FROM secrets_vault').all() as Array<Record<string, unknown>>,
      webhooks: this.store.db.prepare('SELECT * FROM webhooks').all() as Array<Record<string, unknown>>,
      roles: this.store.db.prepare('SELECT * FROM roles').all() as Array<Record<string, unknown>>,
      systemSettings: this.store.db.prepare('SELECT * FROM system_settings').all() as Array<Record<string, unknown>>,
      allowedMounts: this.store.db.prepare('SELECT * FROM allowed_mounts').all() as Array<Record<string, unknown>>,
    };

    const rawJson = JSON.stringify(snapshot);
    const checksumSha256 = sha256Hex(rawJson);
    const { ciphertext, keyVersion } = this.kms.encrypt(rawJson);
    const sizeBytes = Buffer.byteLength(ciphertext, 'utf8');

    this.store.db
      .prepare(
        `INSERT INTO backups (id, label, checksum_sha256, kms_key_version, size_bytes, payload_ciphertext, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        label.trim() || `Snapshot ${createdAt.slice(0, 16)}`,
        checksumSha256,
        keyVersion,
        sizeBytes,
        ciphertext,
        actor.email,
        createdAt
      );

    this.store.appendAudit({
      actorId: actor.id,
      actorEmail: actor.email,
      action: 'BACKUP_CREATED',
      resourceType: 'backup',
      resourceId: id,
      details: { checksumSha256, sizeBytes, kmsKeyVersion: keyVersion, schemaVersion: snapshot.schemaVersion },
      ipAddress: actor.ip,
    });

    return {
      id,
      label: label.trim() || `Snapshot ${createdAt.slice(0, 16)}`,
      checksumSha256,
      kmsKeyVersion: keyVersion,
      sizeBytes,
      createdBy: actor.email,
      createdAt,
    };
  }

  public verifySnapshot(backupId: string): {
    valid: boolean;
    checksumSha256: string;
    computedSha256: string;
    counts: { jobs: number; secrets: number; webhooks: number; dependencies: number };
  } {
    const row = this.store.db
      .prepare('SELECT checksum_sha256, payload_ciphertext FROM backups WHERE id = ?')
      .get(backupId) as { checksum_sha256: string; payload_ciphertext: string } | undefined;

    if (!row) {
      throw new Error('Backup snapshot not found');
    }

    const decrypted = this.kms.decrypt(row.payload_ciphertext);
    const computedSha256 = sha256Hex(decrypted);
    const parsed = JSON.parse(decrypted) as SnapshotPayload;

    return {
      valid: computedSha256 === row.checksum_sha256,
      checksumSha256: row.checksum_sha256,
      computedSha256,
      counts: {
        jobs: parsed.jobs?.length ?? 0,
        secrets: parsed.secretsVault?.length ?? 0,
        webhooks: parsed.webhooks?.length ?? 0,
        dependencies: parsed.jobDependencies?.length ?? 0,
      },
    };
  }

  /**
   * Transactionally restores an encrypted backup snapshot after strictly verifying its SHA-256 checksum.
   * Restores roles, settings, allowed mounts, jobs, versions, DAG dependencies, secrets vault, and webhooks
   * without breaking active users/sessions or audit chain history.
   */
  public restoreSnapshot(
    backupId: string,
    actor: { id: string; email: string; ip?: string }
  ): BackupRestoreResult {
    const row = this.store.db
      .prepare('SELECT id, label, checksum_sha256, payload_ciphertext FROM backups WHERE id = ?')
      .get(backupId) as
      | { id: string; label: string; checksum_sha256: string; payload_ciphertext: string }
      | undefined;

    if (!row) {
      throw new Error('Backup snapshot not found');
    }

    const decrypted = this.kms.decrypt(row.payload_ciphertext);
    const computedSha256 = sha256Hex(decrypted);
    if (computedSha256 !== row.checksum_sha256) {
      throw new Error('Backup integrity check failed: SHA-256 checksum mismatch (restore aborted)');
    }

    const parsed = JSON.parse(decrypted) as SnapshotPayload;
    const restoredAt = new Date().toISOString();

    const jobs = Array.isArray(parsed.jobs) ? parsed.jobs : [];
    const jobVersions = Array.isArray(parsed.jobVersions) ? parsed.jobVersions : [];
    const jobDependencies = Array.isArray(parsed.jobDependencies) ? parsed.jobDependencies : [];
    const secrets = Array.isArray(parsed.secretsVault) ? parsed.secretsVault : [];
    const webhooks = Array.isArray(parsed.webhooks) ? parsed.webhooks : [];
    const roles = Array.isArray(parsed.roles) ? parsed.roles : [];
    const settings = Array.isArray(parsed.systemSettings) ? parsed.systemSettings : [];
    const mounts = Array.isArray(parsed.allowedMounts) ? parsed.allowedMounts : [];

    this.store.runInImmediateTransaction(() => {
      // 1. Upsert roles (never delete system roles referenced by active users)
      const upsertRole = this.store.db.prepare(
        `INSERT INTO roles (id, name, description, permissions_json, is_system)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           permissions_json = excluded.permissions_json,
           is_system = excluded.is_system`
      );
      for (const r of roles) {
        upsertRole.run(
          String(r.id),
          String(r.name),
          String(r.description ?? ''),
          String(r.permissions_json ?? '[]'),
          Number(r.is_system ?? 1)
        );
      }

      // 2. Replace configuration tables inside the transaction
      this.store.db.prepare('DELETE FROM job_dependencies').run();
      this.store.db.prepare('DELETE FROM job_versions').run();
      this.store.db.prepare('DELETE FROM secrets_vault').run();
      this.store.db.prepare('DELETE FROM webhooks').run();
      this.store.db.prepare('DELETE FROM jobs').run();

      if (parsed.allowedMounts) {
        this.store.db.prepare('DELETE FROM allowed_mounts').run();
        const insMount = this.store.db.prepare(
          `INSERT INTO allowed_mounts (id, name, host_path, container_path, access_mode, description, enabled, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const m of mounts) {
          insMount.run(
            String(m.id),
            String(m.name),
            String(m.host_path),
            String(m.container_path),
            String(m.access_mode ?? 'ro'),
            String(m.description ?? ''),
            Number(m.enabled ?? 1),
            String(m.created_by ?? actor.email),
            String(m.created_at ?? restoredAt)
          );
        }
      }

      const insJob = this.store.db.prepare(
        `INSERT INTO jobs (
          id, name, slug, description, tags_json, runtime, status, cron_expression, timezone,
          working_dir, timeout_seconds, max_retries, retry_backoff_sec, concurrency_policy,
          expected_exit_code, secret_keys_json, isolation_mode, container_image, memory_limit_mb,
          cpu_limit, network_mode, allowed_mount_ids_json, target_agent_tag, current_version,
          script_body, http_url, http_method, http_headers_json, next_run_at, last_run_at,
          last_run_status, avg_duration_ms, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const j of jobs) {
        insJob.run(
          String(j.id),
          String(j.name),
          String(j.slug),
          String(j.description ?? ''),
          String(j.tags_json ?? '[]'),
          String(j.runtime),
          String(j.status === 'RUNNING' ? 'ACTIVE' : (j.status ?? 'ACTIVE')),
          String(j.cron_expression),
          String(j.timezone ?? 'Europe/Rome'),
          j.working_dir ? String(j.working_dir) : null,
          Number(j.timeout_seconds ?? 30),
          Number(j.max_retries ?? 0),
          Number(j.retry_backoff_sec ?? 5),
          String(j.concurrency_policy ?? 'FORBID_OVERLAP'),
          Number(j.expected_exit_code ?? 0),
          String(j.secret_keys_json ?? '[]'),
          String(j.isolation_mode ?? 'local'),
          j.container_image ? String(j.container_image) : null,
          Number(j.memory_limit_mb ?? 256),
          Number(j.cpu_limit ?? 0.5),
          String(j.network_mode ?? 'none'),
          String(j.allowed_mount_ids_json ?? '[]'),
          j.target_agent_tag ? String(j.target_agent_tag) : null,
          Number(j.current_version ?? 1),
          String(j.script_body ?? ''),
          j.http_url ? String(j.http_url) : null,
          j.http_method ? String(j.http_method) : null,
          String(j.http_headers_json ?? '{}'),
          j.next_run_at ? String(j.next_run_at) : null,
          j.last_run_at ? String(j.last_run_at) : null,
          j.last_run_status ? String(j.last_run_status) : null,
          Number(j.avg_duration_ms ?? 0),
          String(j.created_at ?? restoredAt),
          String(j.updated_at ?? restoredAt)
        );
      }

      const insVer = this.store.db.prepare(
        `INSERT INTO job_versions (id, job_id, version, script_body, script_sha256, change_note, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const v of jobVersions) {
        insVer.run(
          String(v.id),
          String(v.job_id),
          Number(v.version ?? 1),
          String(v.script_body ?? ''),
          String(v.script_sha256 ?? ''),
          String(v.change_note ?? ''),
          String(v.created_by ?? actor.email),
          String(v.created_at ?? restoredAt)
        );
      }

      const insDep = this.store.db.prepare(
        `INSERT INTO job_dependencies (id, parent_job_id, child_job_id, condition, join_mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const d of jobDependencies) {
        insDep.run(
          String(d.id),
          String(d.parent_job_id),
          String(d.child_job_id),
          String(d.condition ?? 'ON_SUCCESS'),
          String(d.join_mode ?? 'ALL_PARENTS'),
          String(d.created_at ?? restoredAt)
        );
      }

      const insSec = this.store.db.prepare(
        `INSERT INTO secrets_vault (id, key_name, scope, job_id, description, ciphertext, kms_key_version, created_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const s of secrets) {
        insSec.run(
          String(s.id),
          String(s.key_name),
          String(s.scope ?? 'global'),
          s.job_id ? String(s.job_id) : null,
          String(s.description ?? ''),
          String(s.ciphertext),
          Number(s.kms_key_version ?? 1),
          String(s.created_by ?? actor.email),
          String(s.updated_at ?? restoredAt)
        );
      }

      const insWh = this.store.db.prepare(
        `INSERT INTO webhooks (id, name, url, events_json, secret_ciphertext, kms_key_version, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const w of webhooks) {
        insWh.run(
          String(w.id),
          String(w.name),
          String(w.url),
          String(w.events_json ?? '[]'),
          String(w.secret_ciphertext),
          Number(w.kms_key_version ?? 1),
          Number(w.enabled ?? 1),
          String(w.created_at ?? restoredAt),
          String(w.updated_at ?? restoredAt)
        );
      }

      const upsertSetting = this.store.db.prepare(
        `INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      );
      for (const st of settings) {
        upsertSetting.run(String(st.key), String(st.value_json), String(st.updated_at ?? restoredAt));
      }

      this.store.appendAudit({
        actorId: actor.id,
        actorEmail: actor.email,
        action: 'BACKUP_RESTORED',
        resourceType: 'backup',
        resourceId: row.id,
        details: {
          label: row.label,
          checksumSha256: row.checksum_sha256,
          jobs: jobs.length,
          jobVersions: jobVersions.length,
          jobDependencies: jobDependencies.length,
          secrets: secrets.length,
          webhooks: webhooks.length,
        },
        ipAddress: actor.ip,
      });
    });

    return {
      backupId: row.id,
      restoredAt,
      checksumSha256: row.checksum_sha256,
      counts: {
        jobs: jobs.length,
        jobVersions: jobVersions.length,
        jobDependencies: jobDependencies.length,
        secrets: secrets.length,
        webhooks: webhooks.length,
        allowedMounts: mounts.length,
        settings: settings.length,
      },
    };
  }
}
