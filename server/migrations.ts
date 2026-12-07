import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PostgresPersistenceAdapter } from './pgAdapter.js';
import type { AppliedMigrationRecord, MigrationStatusReport } from './types.js';

export interface MigrationDefinition {
  version: number;
  name: string;
  description: string;
  reversible: boolean;
  upSqlite: (db: DatabaseSync) => void;
  downSqlite?: (db: DatabaseSync) => void;
  upPostgres: string[];
  downPostgres?: string[];
  /** Canonical SQL fingerprint seed so SHA-256 is deterministic across runs */
  canonicalSpec: string;
}

function ensureSqliteColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export const MIGRATIONS: readonly MigrationDefinition[] = [
  {
    version: 1,
    name: '0001_initial_core_schema',
    description: 'Core RBAC, users, sessions, API keys, KMS, jobs, versions, runs, logs, DLQ, vault, webhooks, audit chain, backups, mounts, remote agents',
    reversible: false,
    canonicalSpec: 'cronforge:v1:core-schema:roles,users,sessions,api_keys,kms_keys,jobs,job_versions,job_runs,job_run_logs,job_dlq,secrets_vault,webhooks,webhook_deliveries,audit_logs,backups,system_settings,allowed_mounts,remote_agents,agent_enrollment_tokens,agent_dispatch_queue',
    upSqlite: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS roles (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL,
          permissions_json TEXT NOT NULL,
          is_system INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          full_name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role_id TEXT NOT NULL REFERENCES roles(id),
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          last_login_at TEXT
        );

        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          csrf_token TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS api_keys (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          key_prefix TEXT NOT NULL,
          key_hash TEXT NOT NULL UNIQUE,
          scopes_json TEXT NOT NULL,
          rate_limit_tier TEXT NOT NULL DEFAULT 'standard',
          created_by TEXT NOT NULL,
          revoked INTEGER NOT NULL DEFAULT 0,
          last_used_at TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS kms_keys (
          version INTEGER PRIMARY KEY,
          salt_hex TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          rotated_at TEXT
        );

        CREATE TABLE IF NOT EXISTS jobs (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL DEFAULT '',
          tags_json TEXT NOT NULL DEFAULT '[]',
          runtime TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'ACTIVE',
          cron_expression TEXT NOT NULL,
          timezone TEXT NOT NULL DEFAULT 'Europe/Rome',
          working_dir TEXT,
          timeout_seconds INTEGER NOT NULL DEFAULT 30,
          max_retries INTEGER NOT NULL DEFAULT 0,
          retry_backoff_sec INTEGER NOT NULL DEFAULT 5,
          concurrency_policy TEXT NOT NULL DEFAULT 'FORBID_OVERLAP',
          expected_exit_code INTEGER NOT NULL DEFAULT 0,
          secret_keys_json TEXT NOT NULL DEFAULT '[]',
          isolation_mode TEXT NOT NULL DEFAULT 'local',
          container_image TEXT,
          memory_limit_mb INTEGER NOT NULL DEFAULT 256,
          cpu_limit REAL NOT NULL DEFAULT 0.5,
          network_mode TEXT NOT NULL DEFAULT 'none',
          allowed_mount_ids_json TEXT NOT NULL DEFAULT '[]',
          target_agent_tag TEXT,
          current_version INTEGER NOT NULL DEFAULT 1,
          script_body TEXT NOT NULL,
          http_url TEXT,
          http_method TEXT,
          http_headers_json TEXT NOT NULL DEFAULT '{}',
          next_run_at TEXT,
          last_run_at TEXT,
          last_run_status TEXT,
          avg_duration_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS job_versions (
          id TEXT PRIMARY KEY,
          job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
          version INTEGER NOT NULL,
          script_body TEXT NOT NULL,
          script_sha256 TEXT NOT NULL,
          change_note TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(job_id, version)
        );

        CREATE TABLE IF NOT EXISTS job_runs (
          id TEXT PRIMARY KEY,
          job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
          version INTEGER NOT NULL,
          trigger TEXT NOT NULL,
          status TEXT NOT NULL,
          dry_run INTEGER NOT NULL DEFAULT 0,
          exit_code INTEGER,
          duration_ms INTEGER,
          worker TEXT NOT NULL,
          execution_mode TEXT NOT NULL DEFAULT 'local-sandbox',
          fallback_reason TEXT,
          agent_id TEXT,
          pid INTEGER,
          attempt INTEGER NOT NULL DEFAULT 1,
          max_attempts INTEGER NOT NULL DEFAULT 1,
          error_message TEXT,
          env_overrides_json TEXT NOT NULL DEFAULT '{}',
          started_at TEXT NOT NULL,
          finished_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_job_runs_job_started ON job_runs(job_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_job_runs_status ON job_runs(status);

        CREATE TABLE IF NOT EXISTS job_run_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES job_runs(id) ON DELETE CASCADE,
          ts TEXT NOT NULL,
          stream TEXT NOT NULL,
          line TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_job_run_logs_run ON job_run_logs(run_id, id ASC);

        CREATE TABLE IF NOT EXISTS job_dlq (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES job_runs(id) ON DELETE CASCADE,
          job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
          exit_code INTEGER,
          error_code TEXT NOT NULL,
          error_summary TEXT NOT NULL,
          env_overrides_json TEXT NOT NULL DEFAULT '{}',
          replayed INTEGER NOT NULL DEFAULT 0,
          replayed_run_id TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS secrets_vault (
          id TEXT PRIMARY KEY,
          key_name TEXT NOT NULL,
          scope TEXT NOT NULL DEFAULT 'global',
          job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
          description TEXT NOT NULL DEFAULT '',
          ciphertext TEXT NOT NULL,
          kms_key_version INTEGER NOT NULL,
          created_by TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(key_name, scope, job_id)
        );

        CREATE TABLE IF NOT EXISTS webhooks (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          url TEXT NOT NULL,
          events_json TEXT NOT NULL,
          secret_ciphertext TEXT NOT NULL,
          kms_key_version INTEGER NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS webhook_deliveries (
          id TEXT PRIMARY KEY,
          webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
          event TEXT NOT NULL,
          status_code INTEGER,
          success INTEGER NOT NULL DEFAULT 0,
          response_preview TEXT NOT NULL DEFAULT '',
          signature_header TEXT NOT NULL,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          actor_email TEXT NOT NULL,
          action TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          details_json TEXT NOT NULL,
          ip_address TEXT NOT NULL,
          prev_hash TEXT NOT NULL,
          record_hash TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS backups (
          id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          checksum_sha256 TEXT NOT NULL,
          kms_key_version INTEGER NOT NULL,
          size_bytes INTEGER NOT NULL,
          payload_ciphertext TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS system_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS allowed_mounts (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          host_path TEXT NOT NULL,
          container_path TEXT NOT NULL,
          access_mode TEXT NOT NULL DEFAULT 'ro',
          description TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS remote_agents (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          tags_json TEXT NOT NULL DEFAULT '[]',
          os_platform TEXT NOT NULL DEFAULT 'linux',
          arch TEXT NOT NULL DEFAULT 'x64',
          runner_version TEXT NOT NULL DEFAULT '1.0.0',
          transport_mode TEXT NOT NULL DEFAULT 'https-sse',
          status TEXT NOT NULL DEFAULT 'OFFLINE',
          last_heartbeat_at TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS agent_enrollment_tokens (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          tags_json TEXT NOT NULL DEFAULT '[]',
          expires_at TEXT NOT NULL,
          used_at TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS agent_dispatch_queue (
          run_id TEXT PRIMARY KEY REFERENCES job_runs(id) ON DELETE CASCADE,
          agent_id TEXT,
          target_tag TEXT NOT NULL,
          transport_channel TEXT NOT NULL DEFAULT 'https-sse',
          payload_ciphertext TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          claimed_at TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_agent_dispatch_status_tag ON agent_dispatch_queue(status, target_tag);
      `);
    },
    upPostgres: [
      `CREATE TABLE IF NOT EXISTS roles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        permissions_json TEXT NOT NULL,
        is_system INTEGER NOT NULL DEFAULT 1
      )`,
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role_id TEXT NOT NULL REFERENCES roles(id),
        active INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL,
        last_login_at TIMESTAMPTZ
      )`,
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        csrf_token TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        scopes_json TEXT NOT NULL,
        rate_limit_tier TEXT NOT NULL DEFAULT 'standard',
        created_by TEXT NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0,
        last_used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS kms_keys (
        version INTEGER PRIMARY KEY,
        salt_hex TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        rotated_at TIMESTAMPTZ
      )`,
      `CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        runtime TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        cron_expression TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'Europe/Rome',
        working_dir TEXT,
        timeout_seconds INTEGER NOT NULL DEFAULT 30,
        max_retries INTEGER NOT NULL DEFAULT 0,
        retry_backoff_sec INTEGER NOT NULL DEFAULT 5,
        concurrency_policy TEXT NOT NULL DEFAULT 'FORBID_OVERLAP',
        expected_exit_code INTEGER NOT NULL DEFAULT 0,
        secret_keys_json TEXT NOT NULL DEFAULT '[]',
        isolation_mode TEXT NOT NULL DEFAULT 'local',
        container_image TEXT,
        memory_limit_mb INTEGER NOT NULL DEFAULT 256,
        cpu_limit DOUBLE PRECISION NOT NULL DEFAULT 0.5,
        network_mode TEXT NOT NULL DEFAULT 'none',
        allowed_mount_ids_json TEXT NOT NULL DEFAULT '[]',
        target_agent_tag TEXT,
        current_version INTEGER NOT NULL DEFAULT 1,
        script_body TEXT NOT NULL,
        http_url TEXT,
        http_method TEXT,
        http_headers_json TEXT NOT NULL DEFAULT '{}',
        next_run_at TIMESTAMPTZ,
        last_run_at TIMESTAMPTZ,
        last_run_status TEXT,
        avg_duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS job_versions (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        script_body TEXT NOT NULL,
        script_sha256 TEXT NOT NULL,
        change_note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        UNIQUE(job_id, version)
      )`,
      `CREATE TABLE IF NOT EXISTS job_runs (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        dry_run INTEGER NOT NULL DEFAULT 0,
        exit_code INTEGER,
        duration_ms INTEGER,
        worker TEXT NOT NULL,
        execution_mode TEXT NOT NULL DEFAULT 'local-sandbox',
        fallback_reason TEXT,
        agent_id TEXT,
        pid INTEGER,
        attempt INTEGER NOT NULL DEFAULT 1,
        max_attempts INTEGER NOT NULL DEFAULT 1,
        error_message TEXT,
        env_overrides_json TEXT NOT NULL DEFAULT '{}',
        started_at TIMESTAMPTZ NOT NULL,
        finished_at TIMESTAMPTZ
      )`,
      `CREATE INDEX IF NOT EXISTS idx_job_runs_job_started ON job_runs(job_id, started_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_job_runs_status ON job_runs(status)`,
      `CREATE TABLE IF NOT EXISTS job_run_logs (
        id BIGSERIAL PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES job_runs(id) ON DELETE CASCADE,
        ts TIMESTAMPTZ NOT NULL,
        stream TEXT NOT NULL,
        line TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_job_run_logs_run ON job_run_logs(run_id, id ASC)`,
      `CREATE TABLE IF NOT EXISTS job_dlq (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES job_runs(id) ON DELETE CASCADE,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        exit_code INTEGER,
        error_code TEXT NOT NULL,
        error_summary TEXT NOT NULL,
        env_overrides_json TEXT NOT NULL DEFAULT '{}',
        replayed INTEGER NOT NULL DEFAULT 0,
        replayed_run_id TEXT,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS secrets_vault (
        id TEXT PRIMARY KEY,
        key_name TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT 'global',
        job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
        description TEXT NOT NULL DEFAULT '',
        ciphertext TEXT NOT NULL,
        kms_key_version INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        UNIQUE(key_name, scope, job_id)
      )`,
      `CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        events_json TEXT NOT NULL,
        secret_ciphertext TEXT NOT NULL,
        kms_key_version INTEGER NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY,
        webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
        event TEXT NOT NULL,
        status_code INTEGER,
        success INTEGER NOT NULL DEFAULT 0,
        response_preview TEXT NOT NULL DEFAULT '',
        signature_header TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS audit_logs (
        id BIGSERIAL PRIMARY KEY,
        ts TIMESTAMPTZ NOT NULL,
        actor_id TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        details_json TEXT NOT NULL,
        ip_address TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        record_hash TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS backups (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        checksum_sha256 TEXT NOT NULL,
        kms_key_version INTEGER NOT NULL,
        size_bytes INTEGER NOT NULL,
        payload_ciphertext TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS allowed_mounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        host_path TEXT NOT NULL,
        container_path TEXT NOT NULL,
        access_mode TEXT NOT NULL DEFAULT 'ro',
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS remote_agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        token_prefix TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        os_platform TEXT NOT NULL DEFAULT 'linux',
        arch TEXT NOT NULL DEFAULT 'x64',
        runner_version TEXT NOT NULL DEFAULT '1.0.0',
        transport_mode TEXT NOT NULL DEFAULT 'https-sse',
        status TEXT NOT NULL DEFAULT 'OFFLINE',
        last_heartbeat_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS agent_enrollment_tokens (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        token_prefix TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS agent_dispatch_queue (
        run_id TEXT PRIMARY KEY REFERENCES job_runs(id) ON DELETE CASCADE,
        agent_id TEXT,
        target_tag TEXT NOT NULL,
        transport_channel TEXT NOT NULL DEFAULT 'https-sse',
        payload_ciphertext TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        claimed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_agent_dispatch_status_tag ON agent_dispatch_queue(status, target_tag)`,
    ],
  },
  {
    version: 2,
    name: '0002_enterprise_ha_dag_fleet',
    description: 'DAG dependencies, cluster HA leases, fleet release manifests, async dispatch metadata, webhook backoff retries',
    reversible: false,
    canonicalSpec: 'cronforge:v2:enterprise:job_dependencies,cluster_leases,agent_release_manifests,async_dispatch_cols,webhook_retry_cols',
    upSqlite: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS job_dependencies (
          id TEXT PRIMARY KEY,
          parent_job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
          child_job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
          condition TEXT NOT NULL DEFAULT 'ON_SUCCESS',
          join_mode TEXT NOT NULL DEFAULT 'ALL_PARENTS',
          created_at TEXT NOT NULL,
          UNIQUE(parent_job_id, child_job_id)
        );
        CREATE INDEX IF NOT EXISTS idx_job_deps_parent ON job_dependencies(parent_job_id);
        CREATE INDEX IF NOT EXISTS idx_job_deps_child ON job_dependencies(child_job_id);

        CREATE TABLE IF NOT EXISTS cluster_leases (
          lease_name TEXT PRIMARY KEY,
          holder_id TEXT NOT NULL,
          acquired_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS agent_release_manifests (
          id TEXT PRIMARY KEY,
          version TEXT NOT NULL,
          platform TEXT NOT NULL DEFAULT 'all',
          arch TEXT NOT NULL DEFAULT 'all',
          download_url TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          signature_hex TEXT NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          mandatory INTEGER NOT NULL DEFAULT 0,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);

      ensureSqliteColumn(db, 'jobs', 'isolation_mode', "TEXT NOT NULL DEFAULT 'local'");
      ensureSqliteColumn(db, 'jobs', 'container_image', 'TEXT');
      ensureSqliteColumn(db, 'jobs', 'memory_limit_mb', 'INTEGER NOT NULL DEFAULT 256');
      ensureSqliteColumn(db, 'jobs', 'cpu_limit', 'REAL NOT NULL DEFAULT 0.5');
      ensureSqliteColumn(db, 'jobs', 'network_mode', "TEXT NOT NULL DEFAULT 'none'");
      ensureSqliteColumn(db, 'jobs', 'allowed_mount_ids_json', "TEXT NOT NULL DEFAULT '[]'");
      ensureSqliteColumn(db, 'jobs', 'target_agent_tag', 'TEXT');

      ensureSqliteColumn(db, 'job_runs', 'execution_mode', "TEXT NOT NULL DEFAULT 'local-sandbox'");
      ensureSqliteColumn(db, 'job_runs', 'fallback_reason', 'TEXT');
      ensureSqliteColumn(db, 'job_runs', 'agent_id', 'TEXT');
      ensureSqliteColumn(db, 'job_runs', 'workflow_run_id', 'TEXT');
      ensureSqliteColumn(db, 'job_runs', 'correlation_id', 'TEXT');
      ensureSqliteColumn(db, 'job_runs', 'callback_url', 'TEXT');

      ensureSqliteColumn(db, 'remote_agents', 'max_concurrent_jobs', 'INTEGER NOT NULL DEFAULT 2');
      ensureSqliteColumn(db, 'remote_agents', 'target_version', 'TEXT');
      ensureSqliteColumn(db, 'remote_agents', 'update_status', "TEXT NOT NULL DEFAULT 'UP_TO_DATE'");

      ensureSqliteColumn(db, 'webhook_deliveries', 'payload_json', 'TEXT');
      ensureSqliteColumn(db, 'webhook_deliveries', 'attempt_count', 'INTEGER NOT NULL DEFAULT 1');
      ensureSqliteColumn(db, 'webhook_deliveries', 'max_attempts', 'INTEGER NOT NULL DEFAULT 4');
      ensureSqliteColumn(db, 'webhook_deliveries', 'next_retry_at', 'TEXT');

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_job_runs_started_status ON job_runs(started_at DESC, status);
        CREATE INDEX IF NOT EXISTS idx_job_runs_workflow ON job_runs(workflow_run_id);
        CREATE INDEX IF NOT EXISTS idx_job_run_logs_ts ON job_run_logs(ts);
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_retry ON webhook_deliveries(success, next_retry_at);
      `);
    },
    upPostgres: [
      `CREATE TABLE IF NOT EXISTS job_dependencies (
        id TEXT PRIMARY KEY,
        parent_job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        child_job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        condition TEXT NOT NULL DEFAULT 'ON_SUCCESS',
        join_mode TEXT NOT NULL DEFAULT 'ALL_PARENTS',
        created_at TIMESTAMPTZ NOT NULL,
        UNIQUE(parent_job_id, child_job_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_job_deps_parent ON job_dependencies(parent_job_id)`,
      `CREATE INDEX IF NOT EXISTS idx_job_deps_child ON job_dependencies(child_job_id)`,
      `CREATE TABLE IF NOT EXISTS cluster_leases (
        lease_name TEXT PRIMARY KEY,
        holder_id TEXT NOT NULL,
        acquired_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS agent_release_manifests (
        id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'all',
        arch TEXT NOT NULL DEFAULT 'all',
        download_url TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        signature_hex TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        mandatory INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `ALTER TABLE job_runs ADD COLUMN IF NOT EXISTS workflow_run_id TEXT`,
      `ALTER TABLE job_runs ADD COLUMN IF NOT EXISTS correlation_id TEXT`,
      `ALTER TABLE job_runs ADD COLUMN IF NOT EXISTS callback_url TEXT`,
      `ALTER TABLE remote_agents ADD COLUMN IF NOT EXISTS max_concurrent_jobs INTEGER NOT NULL DEFAULT 2`,
      `ALTER TABLE remote_agents ADD COLUMN IF NOT EXISTS target_version TEXT`,
      `ALTER TABLE remote_agents ADD COLUMN IF NOT EXISTS update_status TEXT NOT NULL DEFAULT 'UP_TO_DATE'`,
      `ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS payload_json TEXT`,
      `ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 4`,
      `ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ`,
      `CREATE INDEX IF NOT EXISTS idx_job_runs_started_status ON job_runs(started_at DESC, status)`,
      `CREATE INDEX IF NOT EXISTS idx_job_runs_workflow ON job_runs(workflow_run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_job_run_logs_ts ON job_run_logs(ts)`,
      `CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_retry ON webhook_deliveries(success, next_retry_at)`,
    ],
  },
  {
    version: 3,
    name: '0003_xcom_ed25519_mtls_otel',
    description: 'Typed DAG XCom artifacts table, Ed25519 asymmetric manifest signatures, remote agent mTLS fingerprints, and OpenTelemetry trace/span columns',
    reversible: true,
    canonicalSpec: 'cronforge:v3:xcom-ed25519-mtls-otel:workflow_xcom,ed25519_signature,public_key_id,client_cert_fingerprint,mtls_verified,trace_id,span_id',
    upSqlite: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS workflow_xcom (
          id TEXT PRIMARY KEY,
          workflow_run_id TEXT NOT NULL,
          run_id TEXT NOT NULL REFERENCES job_runs(id) ON DELETE CASCADE,
          job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          value_type TEXT NOT NULL DEFAULT 'string',
          payload_json TEXT NOT NULL,
          redacted INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          UNIQUE(workflow_run_id, job_id, key)
        );
        CREATE INDEX IF NOT EXISTS idx_workflow_xcom_wf ON workflow_xcom(workflow_run_id, created_at ASC);
        CREATE INDEX IF NOT EXISTS idx_workflow_xcom_run ON workflow_xcom(run_id);
      `);

      ensureSqliteColumn(db, 'agent_release_manifests', 'ed25519_signature', 'TEXT');
      ensureSqliteColumn(db, 'agent_release_manifests', 'public_key_id', 'TEXT');
      ensureSqliteColumn(db, 'remote_agents', 'client_cert_fingerprint', 'TEXT');
      ensureSqliteColumn(db, 'remote_agents', 'mtls_verified', 'INTEGER NOT NULL DEFAULT 0');
      ensureSqliteColumn(db, 'job_runs', 'trace_id', 'TEXT');
      ensureSqliteColumn(db, 'job_runs', 'span_id', 'TEXT');

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_job_runs_trace ON job_runs(trace_id);
      `);
    },
    downSqlite: (db) => {
      db.exec(`
        DROP INDEX IF EXISTS idx_workflow_xcom_wf;
        DROP INDEX IF EXISTS idx_workflow_xcom_run;
        DROP TABLE IF EXISTS workflow_xcom;
        DROP INDEX IF EXISTS idx_job_runs_trace;
      `);
    },
    upPostgres: [
      `CREATE TABLE IF NOT EXISTS workflow_xcom (
        id TEXT PRIMARY KEY,
        workflow_run_id TEXT NOT NULL,
        run_id TEXT NOT NULL REFERENCES job_runs(id) ON DELETE CASCADE,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value_type TEXT NOT NULL DEFAULT 'string',
        payload_json TEXT NOT NULL,
        redacted INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL,
        UNIQUE(workflow_run_id, job_id, key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_workflow_xcom_wf ON workflow_xcom(workflow_run_id, created_at ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_workflow_xcom_run ON workflow_xcom(run_id)`,
      `ALTER TABLE agent_release_manifests ADD COLUMN IF NOT EXISTS ed25519_signature TEXT`,
      `ALTER TABLE agent_release_manifests ADD COLUMN IF NOT EXISTS public_key_id TEXT`,
      `ALTER TABLE remote_agents ADD COLUMN IF NOT EXISTS client_cert_fingerprint TEXT`,
      `ALTER TABLE remote_agents ADD COLUMN IF NOT EXISTS mtls_verified INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE job_runs ADD COLUMN IF NOT EXISTS trace_id TEXT`,
      `ALTER TABLE job_runs ADD COLUMN IF NOT EXISTS span_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_job_runs_trace ON job_runs(trace_id)`,
    ],
    downPostgres: [
      `DROP INDEX IF EXISTS idx_workflow_xcom_wf`,
      `DROP INDEX IF EXISTS idx_workflow_xcom_run`,
      `DROP TABLE IF EXISTS workflow_xcom`,
      `DROP INDEX IF EXISTS idx_job_runs_trace`,
    ],
  },
  {
    version: 4,
    name: '0004_high_scale_garage_merkle_indexes',
    description:
      'High-scale composite indexes for windowed scheduler & server-side pagination, Garage S3 log/XCom offload metadata, Audit Merkle batches, and distributed rate-limit buckets',
    reversible: true,
    canonicalSpec:
      'cronforge:v4:high-scale-garage-merkle:idx_jobs_status_next_run,idx_job_runs_job_started,idx_job_runs_status_started,idx_audit_logs_ts_id,idx_job_run_logs_run_id,audit_merkle_batches,rate_limit_buckets,garage_offload_cols',
    upSqlite: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS audit_merkle_batches (
          id TEXT PRIMARY KEY,
          first_audit_id INTEGER NOT NULL,
          last_audit_id INTEGER NOT NULL,
          leaf_count INTEGER NOT NULL,
          merkle_root TEXT NOT NULL,
          prev_batch_hash TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS rate_limit_buckets (
          bucket_key TEXT PRIMARY KEY,
          count INTEGER NOT NULL DEFAULT 0,
          window_reset_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_jobs_status_next_run ON jobs(status, next_run_at);
        CREATE INDEX IF NOT EXISTS idx_job_runs_job_started ON job_runs(job_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_job_runs_status_started ON job_runs(status, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_ts_id ON audit_logs(ts DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_job_run_logs_run_id ON job_run_logs(run_id, id ASC);
        CREATE INDEX IF NOT EXISTS idx_audit_merkle_last ON audit_merkle_batches(last_audit_id DESC);
      `);

      ensureSqliteColumn(db, 'job_runs', 'log_storage_backend', "TEXT NOT NULL DEFAULT 'db'");
      ensureSqliteColumn(db, 'job_runs', 'log_object_key', 'TEXT');
      ensureSqliteColumn(db, 'job_runs', 'log_compressed_bytes', 'INTEGER');
      ensureSqliteColumn(db, 'job_runs', 'log_line_count', 'INTEGER');
      ensureSqliteColumn(db, 'workflow_xcom', 'storage_backend', "TEXT NOT NULL DEFAULT 'db'");
      ensureSqliteColumn(db, 'workflow_xcom', 'object_key', 'TEXT');
    },
    downSqlite: (db) => {
      db.exec(`
        DROP INDEX IF EXISTS idx_audit_merkle_last;
        DROP INDEX IF EXISTS idx_job_run_logs_run_id;
        DROP INDEX IF EXISTS idx_audit_logs_ts_id;
        DROP INDEX IF EXISTS idx_job_runs_status_started;
        DROP INDEX IF EXISTS idx_job_runs_job_started;
        DROP INDEX IF EXISTS idx_jobs_status_next_run;
        DROP TABLE IF EXISTS rate_limit_buckets;
        DROP TABLE IF EXISTS audit_merkle_batches;
      `);
    },
    upPostgres: [
      `CREATE TABLE IF NOT EXISTS audit_merkle_batches (
        id TEXT PRIMARY KEY,
        first_audit_id BIGINT NOT NULL,
        last_audit_id BIGINT NOT NULL,
        leaf_count INTEGER NOT NULL,
        merkle_root TEXT NOT NULL,
        prev_batch_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS rate_limit_buckets (
        bucket_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        window_reset_at BIGINT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_jobs_status_next_run ON jobs(status, next_run_at)`,
      `CREATE INDEX IF NOT EXISTS idx_job_runs_job_started ON job_runs(job_id, started_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_job_runs_status_started ON job_runs(status, started_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_logs_ts_id ON audit_logs(ts DESC, id DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_job_run_logs_run_id ON job_run_logs(run_id, id ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_merkle_last ON audit_merkle_batches(last_audit_id DESC)`,
      `ALTER TABLE job_runs ADD COLUMN IF NOT EXISTS log_storage_backend TEXT NOT NULL DEFAULT 'db'`,
      `ALTER TABLE job_runs ADD COLUMN IF NOT EXISTS log_object_key TEXT`,
      `ALTER TABLE job_runs ADD COLUMN IF NOT EXISTS log_compressed_bytes INTEGER`,
      `ALTER TABLE job_runs ADD COLUMN IF NOT EXISTS log_line_count INTEGER`,
      `ALTER TABLE workflow_xcom ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'db'`,
      `ALTER TABLE workflow_xcom ADD COLUMN IF NOT EXISTS object_key TEXT`,
    ],
    downPostgres: [
      `DROP INDEX IF EXISTS idx_audit_merkle_last`,
      `DROP INDEX IF EXISTS idx_job_run_logs_run_id`,
      `DROP INDEX IF EXISTS idx_audit_logs_ts_id`,
      `DROP INDEX IF EXISTS idx_job_runs_status_started`,
      `DROP INDEX IF EXISTS idx_job_runs_job_started`,
      `DROP INDEX IF EXISTS idx_jobs_status_next_run`,
      `DROP TABLE IF EXISTS rate_limit_buckets`,
      `DROP TABLE IF EXISTS audit_merkle_batches`,
    ],
  },
  {
    version: 5,
    name: '0005_async_results_outbox_actions',
    description:
      'Versioned async result delivery state machine (run_results), Claim-Check artifact registry (run_artifacts), Transactional Outbox (state_outbox_events), and Event-Driven State-Transition Actions (state_transition_rules)',
    reversible: true,
    canonicalSpec:
      'cronforge:v5:async-results-outbox:run_results,run_artifacts,state_outbox_events,state_transition_rules',
    upSqlite: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS run_results (
          run_id TEXT PRIMARY KEY REFERENCES job_runs(id) ON DELETE CASCADE,
          job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
          correlation_id TEXT,
          idempotency_key TEXT,
          schema_version TEXT NOT NULL DEFAULT 'cronforge.result.v1',
          data_schema TEXT,
          result_state TEXT NOT NULL DEFAULT 'PENDING',
          summary TEXT,
          output_json TEXT,
          output_sha256 TEXT,
          include_output_in_callback INTEGER NOT NULL DEFAULT 0,
          fetched_count INTEGER NOT NULL DEFAULT 0,
          first_fetched_at TEXT,
          last_fetched_at TEXT,
          acknowledged_at TEXT,
          acknowledged_by TEXT,
          ack_note TEXT,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_run_results_correlation ON run_results(correlation_id, created_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_run_results_idempotency ON run_results(job_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_run_results_state ON run_results(result_state, expires_at);

        CREATE TABLE IF NOT EXISTS run_artifacts (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES job_runs(id) ON DELETE CASCADE,
          job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          size_bytes INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT NOT NULL,
          storage_backend TEXT NOT NULL DEFAULT 'local',
          object_key TEXT NOT NULL,
          download_count INTEGER NOT NULL DEFAULT 0,
          last_downloaded_at TEXT,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_run_artifacts_run ON run_artifacts(run_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS state_outbox_events (
          id TEXT PRIMARY KEY,
          event_type TEXT NOT NULL,
          schema_version TEXT NOT NULL DEFAULT 'cronforge.event.v1',
          run_id TEXT,
          job_id TEXT,
          correlation_id TEXT,
          from_state TEXT,
          to_state TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          attempts INTEGER NOT NULL DEFAULT 0,
          dispatched_sinks_json TEXT NOT NULL DEFAULT '[]',
          last_error TEXT,
          dispatched_at TEXT,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_state_outbox_status ON state_outbox_events(status, created_at ASC);
        CREATE INDEX IF NOT EXISTS idx_state_outbox_run ON state_outbox_events(run_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS state_transition_rules (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          event_type TEXT NOT NULL,
          job_id_filter TEXT,
          tag_filter TEXT,
          condition_json TEXT,
          action_type TEXT NOT NULL,
          action_config_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_state_rules_event ON state_transition_rules(enabled, event_type);
      `);
    },
    downSqlite: (db) => {
      db.exec(`
        DROP TABLE IF EXISTS state_transition_rules;
        DROP TABLE IF EXISTS state_outbox_events;
        DROP TABLE IF EXISTS run_artifacts;
        DROP TABLE IF EXISTS run_results;
      `);
    },
    upPostgres: [
      `CREATE TABLE IF NOT EXISTS run_results (
        run_id TEXT PRIMARY KEY REFERENCES job_runs(id) ON DELETE CASCADE,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        correlation_id TEXT,
        idempotency_key TEXT,
        schema_version TEXT NOT NULL DEFAULT 'cronforge.result.v1',
        data_schema TEXT,
        result_state TEXT NOT NULL DEFAULT 'PENDING',
        summary TEXT,
        output_json JSONB,
        output_sha256 TEXT,
        include_output_in_callback BOOLEAN NOT NULL DEFAULT FALSE,
        fetched_count INTEGER NOT NULL DEFAULT 0,
        first_fetched_at TIMESTAMPTZ,
        last_fetched_at TIMESTAMPTZ,
        acknowledged_at TIMESTAMPTZ,
        acknowledged_by TEXT,
        ack_note TEXT,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_run_results_correlation ON run_results(correlation_id, created_at DESC)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_run_results_idempotency ON run_results(job_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
      `CREATE TABLE IF NOT EXISTS run_artifacts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES job_runs(id) ON DELETE CASCADE,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        size_bytes BIGINT NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL,
        storage_backend TEXT NOT NULL DEFAULT 'local',
        object_key TEXT NOT NULL,
        download_count INTEGER NOT NULL DEFAULT 0,
        last_downloaded_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_run_artifacts_run ON run_artifacts(run_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS state_outbox_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        schema_version TEXT NOT NULL DEFAULT 'cronforge.event.v1',
        run_id TEXT,
        job_id TEXT,
        correlation_id TEXT,
        from_state TEXT,
        to_state TEXT NOT NULL,
        payload_json JSONB NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        attempts INTEGER NOT NULL DEFAULT 0,
        dispatched_sinks_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        last_error TEXT,
        dispatched_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_state_outbox_status ON state_outbox_events(status, created_at ASC)`,
      `CREATE TABLE IF NOT EXISTS state_transition_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        event_type TEXT NOT NULL,
        job_id_filter TEXT,
        tag_filter TEXT,
        condition_json JSONB,
        action_type TEXT NOT NULL,
        action_config_json JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )`,
    ],
    downPostgres: [
      'DROP TABLE IF EXISTS state_transition_rules',
      'DROP TABLE IF EXISTS state_outbox_events',
      'DROP TABLE IF EXISTS run_artifacts',
      'DROP TABLE IF EXISTS run_results',
    ],
  },
  {
    version: 6,
    name: 'v6_schedule_blackouts_holidays_and_misfire_policy',
    description: 'Add misfire policy, misfire grace seconds, holiday calendar, and custom blackout windows to jobs',
    canonicalSpec:
      'v6:jobs.misfire_policy,jobs.misfire_grace_sec,jobs.holiday_calendar,jobs.blackout_windows_json',
    reversible: true,
    upSqlite: (db) => {
      ensureSqliteColumn(db, 'jobs', 'misfire_policy', "TEXT NOT NULL DEFAULT 'SKIP'");
      ensureSqliteColumn(db, 'jobs', 'misfire_grace_sec', 'INTEGER NOT NULL DEFAULT 60');
      ensureSqliteColumn(db, 'jobs', 'holiday_calendar', "TEXT NOT NULL DEFAULT 'none'");
      ensureSqliteColumn(db, 'jobs', 'blackout_windows_json', "TEXT NOT NULL DEFAULT '[]'");
    },
    downSqlite: (db) => {
      const cols = new Set(
        (db.prepare('PRAGMA table_info(jobs)').all() as Array<{ name: string }>).map((c) => c.name)
      );
      if (cols.has('blackout_windows_json')) db.exec('ALTER TABLE jobs DROP COLUMN blackout_windows_json');
      if (cols.has('holiday_calendar')) db.exec('ALTER TABLE jobs DROP COLUMN holiday_calendar');
      if (cols.has('misfire_grace_sec')) db.exec('ALTER TABLE jobs DROP COLUMN misfire_grace_sec');
      if (cols.has('misfire_policy')) db.exec('ALTER TABLE jobs DROP COLUMN misfire_policy');
    },
    upPostgres: [
      "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS misfire_policy TEXT NOT NULL DEFAULT 'SKIP'",
      'ALTER TABLE jobs ADD COLUMN IF NOT EXISTS misfire_grace_sec INTEGER NOT NULL DEFAULT 60',
      "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS holiday_calendar TEXT NOT NULL DEFAULT 'none'",
      "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS blackout_windows_json TEXT NOT NULL DEFAULT '[]'",
    ],
    downPostgres: [
      'ALTER TABLE jobs DROP COLUMN IF EXISTS blackout_windows_json',
      'ALTER TABLE jobs DROP COLUMN IF EXISTS holiday_calendar',
      'ALTER TABLE jobs DROP COLUMN IF EXISTS misfire_grace_sec',
      'ALTER TABLE jobs DROP COLUMN IF EXISTS misfire_policy',
    ],
  },
];

export function computeMigrationChecksum(migration: MigrationDefinition): string {
  const payload = JSON.stringify({
    version: migration.version,
    name: migration.name,
    canonicalSpec: migration.canonicalSpec,
    upPostgresCount: migration.upPostgres.length,
    reversible: migration.reversible,
  });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export class MigrationEngine {
  private readonly definitions: readonly MigrationDefinition[];

  constructor(definitions: readonly MigrationDefinition[] = MIGRATIONS) {
    this.definitions = [...definitions].sort((a, b) => a.version - b.version);
  }

  public ensureHistoryTableSqlite(db: DatabaseSync): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum_sha256 TEXT NOT NULL,
        dialect TEXT NOT NULL DEFAULT 'sqlite',
        execution_ms INTEGER NOT NULL DEFAULT 0,
        applied_at TEXT NOT NULL
      );
    `);
  }

  public applyPendingSqlite(db: DatabaseSync): { appliedVersions: number[]; currentVersion: number } {
    this.ensureHistoryTableSqlite(db);

    const existingRows = db
      .prepare('SELECT version, name, checksum_sha256 FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number; name: string; checksum_sha256: string }>;
    const existingByVer = new Map(existingRows.map((r) => [Number(r.version), r]));

    const appliedVersions: number[] = [];

    for (const def of this.definitions) {
      const expectedChecksum = computeMigrationChecksum(def);
      const existing = existingByVer.get(def.version);
      if (existing) {
        if (existing.checksum_sha256 !== expectedChecksum) {
          throw new Error(
            `Migration checksum drift detected for v${def.version} (${def.name}): expected ${expectedChecksum.slice(0, 12)}, found ${existing.checksum_sha256.slice(0, 12)}`
          );
        }
        continue;
      }

      const started = Date.now();
      db.exec('BEGIN IMMEDIATE');
      try {
        def.upSqlite(db);
        const elapsedMs = Math.max(1, Date.now() - started);
        db.prepare(
          `INSERT INTO schema_migrations (version, name, checksum_sha256, dialect, execution_ms, applied_at)
           VALUES (?, ?, ?, 'sqlite', ?, ?)`
        ).run(def.version, def.name, expectedChecksum, elapsedMs, new Date().toISOString());
        db.exec('COMMIT');
        appliedVersions.push(def.version);
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      }
    }

    const latestRow = db.prepare('SELECT COALESCE(MAX(version), 0) as v FROM schema_migrations').get() as { v: number };
    return { appliedVersions, currentVersion: Number(latestRow.v) };
  }

  public async applyPendingPostgres(pg: PostgresPersistenceAdapter): Promise<{ appliedVersions: number[]; currentVersion: number }> {
    if (!pg.isConfigured()) {
      return { appliedVersions: [], currentVersion: 0 };
    }
    await pg.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum_sha256 TEXT NOT NULL,
        dialect TEXT NOT NULL DEFAULT 'postgres',
        execution_ms INTEGER NOT NULL DEFAULT 0,
        applied_at TIMESTAMPTZ NOT NULL
      )
    `);

    const existing = await pg.query<{ version: number; name: string; checksum_sha256: string }>(
      'SELECT version, name, checksum_sha256 FROM schema_migrations ORDER BY version ASC'
    );
    const byVer = new Map(existing.rows.map((r) => [Number(r.version), r]));
    const appliedVersions: number[] = [];

    for (const def of this.definitions) {
      const expectedChecksum = computeMigrationChecksum(def);
      const found = byVer.get(def.version);
      if (found) {
        if (found.checksum_sha256 !== expectedChecksum) {
          throw new Error(`PostgreSQL migration checksum drift on v${def.version} (${def.name})`);
        }
        continue;
      }

      const started = Date.now();
      await pg.withTransaction(async (client) => {
        for (const stmt of def.upPostgres) {
          await client.query(stmt);
        }
        const elapsedMs = Math.max(1, Date.now() - started);
        await client.query(
          `INSERT INTO schema_migrations (version, name, checksum_sha256, dialect, execution_ms, applied_at)
           VALUES ($1, $2, $3, 'postgres', $4, $5::timestamptz)`,
          [def.version, def.name, expectedChecksum, elapsedMs, new Date().toISOString()]
        );
      });
      appliedVersions.push(def.version);
    }

    const latest = await pg.query<{ v: number }>('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations');
    return { appliedVersions, currentVersion: Number(latest.rows[0]?.v ?? 0) };
  }

  public getStatus(db: DatabaseSync, activeDialect: 'sqlite' | 'postgres'): MigrationStatusReport {
    this.ensureHistoryTableSqlite(db);
    const rows = db
      .prepare('SELECT version, name, checksum_sha256, dialect, execution_ms, applied_at FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{
      version: number;
      name: string;
      checksum_sha256: string;
      dialect: string;
      execution_ms: number;
      applied_at: string;
    }>;

    const defByVer = new Map(this.definitions.map((d) => [d.version, d]));
    const appliedSet = new Set<number>();
    let integrityOk = true;

    const applied: AppliedMigrationRecord[] = rows.map((r) => {
      const ver = Number(r.version);
      appliedSet.add(ver);
      const def = defByVer.get(ver);
      const checksumValid = def ? computeMigrationChecksum(def) === r.checksum_sha256 : false;
      if (!checksumValid) integrityOk = false;
      return {
        version: ver,
        name: String(r.name),
        checksumSha256: String(r.checksum_sha256),
        dialect: r.dialect === 'postgres' ? 'postgres' : 'sqlite',
        executionMs: Number(r.execution_ms ?? 0),
        appliedAt: String(r.applied_at),
        reversible: Boolean(def?.reversible && def?.downSqlite),
        checksumValid,
      };
    });

    const pending = this.definitions
      .filter((d) => !appliedSet.has(d.version))
      .map((d) => ({
        version: d.version,
        name: d.name,
        checksumSha256: computeMigrationChecksum(d),
        reversible: Boolean(d.reversible && d.downSqlite),
      }));

    const currentVersion = applied.length > 0 ? applied[applied.length - 1].version : 0;
    const latestVersion = this.definitions.length > 0 ? this.definitions[this.definitions.length - 1].version : 0;

    return {
      activeDialect,
      currentVersion,
      latestVersion,
      pendingCount: pending.length,
      integrityOk,
      applied,
      pending,
    };
  }

  public verifyIntegrity(db: DatabaseSync, activeDialect: 'sqlite' | 'postgres'): {
    valid: boolean;
    checkedCount: number;
    driftedVersions: Array<{ version: number; name: string; expected: string; actual: string }>;
    missingCoreTables: string[];
    verifiedAt: string;
  } {
    const status = this.getStatus(db, activeDialect);
    const defByVer = new Map(this.definitions.map((d) => [d.version, d]));
    const driftedVersions: Array<{ version: number; name: string; expected: string; actual: string }> = [];

    for (const row of status.applied) {
      const def = defByVer.get(row.version);
      if (!def) {
        driftedVersions.push({
          version: row.version,
          name: row.name,
          expected: 'UNKNOWN_MIGRATION',
          actual: row.checksumSha256,
        });
      } else if (!row.checksumValid) {
        driftedVersions.push({
          version: row.version,
          name: row.name,
          expected: computeMigrationChecksum(def),
          actual: row.checksumSha256,
        });
      }
    }

    const existingTables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
        (t) => t.name
      )
    );
    const requiredTables = [
      'schema_migrations',
      'roles',
      'users',
      'jobs',
      'job_runs',
      'secrets_vault',
      'audit_logs',
      'job_dependencies',
      'cluster_leases',
      'agent_release_manifests',
    ];
    if (status.currentVersion >= 3) {
      requiredTables.push('workflow_xcom');
    }
    if (status.currentVersion >= 4) {
      requiredTables.push('audit_merkle_batches', 'rate_limit_buckets');
    }
    if (status.currentVersion >= 5) {
      requiredTables.push('run_results', 'run_artifacts', 'state_outbox_events', 'state_transition_rules');
    }
    const missingCoreTables = requiredTables.filter((t) => !existingTables.has(t));

    return {
      valid: driftedVersions.length === 0 && missingCoreTables.length === 0,
      checkedCount: status.applied.length,
      driftedVersions,
      missingCoreTables,
      verifiedAt: new Date().toISOString(),
    };
  }

  public rollbackLastSqlite(db: DatabaseSync): {
    rolledBackVersion: number;
    rolledBackName: string;
    currentVersion: number;
  } {
    this.ensureHistoryTableSqlite(db);
    const latest = db
      .prepare('SELECT version, name FROM schema_migrations ORDER BY version DESC LIMIT 1')
      .get() as { version: number; name: string } | undefined;

    if (!latest) {
      throw new Error('No applied migrations to roll back');
    }

    const def = this.definitions.find((d) => d.version === Number(latest.version));
    if (!def || !def.reversible || !def.downSqlite) {
      throw new Error(
        `Migration v${latest.version} (${latest.name}) is a core non-reversible schema baseline and cannot be rolled back`
      );
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      def.downSqlite(db);
      db.prepare('DELETE FROM schema_migrations WHERE version = ?').run(def.version);
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }

    const nextLatest = db.prepare('SELECT COALESCE(MAX(version), 0) as v FROM schema_migrations').get() as { v: number };
    return {
      rolledBackVersion: def.version,
      rolledBackName: def.name,
      currentVersion: Number(nextLatest.v),
    };
  }

  public getPostgresMigrationPlan(): Array<{ version: number; name: string; statements: string[]; checksumSha256: string }> {
    return this.definitions.map((d) => ({
      version: d.version,
      name: d.name,
      statements: [...d.upPostgres],
      checksumSha256: computeMigrationChecksum(d),
    }));
  }
}
