import { createDatabaseHandle, type DatabaseHandle } from './client.js';
import { runMigrations } from './migrate.js';

const ALL_APP_TABLES = [
  'audit_merkle_batches',
  'audit_logs',
  'state_transition_rules',
  'state_outbox_events',
  'run_artifacts',
  'run_results',
  'workflow_xcom',
  'job_dependencies',
  'job_concurrency_locks',
  'agent_dispatch_queue',
  'agent_enrollment_tokens',
  'agent_release_manifests',
  'remote_agents',
  'webhook_deliveries',
  'webhooks',
  'job_dlq',
  'job_run_logs',
  'job_runs',
  'job_versions',
  'secrets_vault',
  'jobs',
  'backups',
  'allowed_mounts',
  'kms_keys',
  'sse_tickets',
  'sessions',
  'api_keys',
  'users',
  'roles',
  'system_settings',
  'cluster_leases',
  'rate_limit_buckets',
];

let sharedWorkerHandle: DatabaseHandle | null = null;

/**
 * Returns a shared, migrated PGlite (or TEST_DATABASE_URL) handle per Node test worker
 * to prevent OOM when running dozens of integration tests sequentially.
 */
export async function getSharedTestDatabase(): Promise<DatabaseHandle> {
  if (!sharedWorkerHandle) {
    const pgUrl = process.env.TEST_DATABASE_URL?.trim();
    sharedWorkerHandle = await createDatabaseHandle(pgUrl ? { databaseUrl: pgUrl } : { memory: true });
    await runMigrations(sharedWorkerHandle);
  }
  await resetTestDatabase(sharedWorkerHandle);
  return sharedWorkerHandle;
}

/**
 * Rapidly truncates all 32 application tables and resets BIGSERIAL sequences
 * using the owner connection so each test case starts with a clean PostgreSQL 18 state in ~15ms.
 */
export async function resetTestDatabase(handle: DatabaseHandle): Promise<void> {
  await handle.execScript(`TRUNCATE TABLE ${ALL_APP_TABLES.join(', ')} RESTART IDENTITY CASCADE;`);
}

export async function closeSharedTestDatabase(): Promise<void> {
  if (sharedWorkerHandle) {
    const h = sharedWorkerHandle;
    sharedWorkerHandle = null;
    await h.close();
  }
}
