-- Least-privilege runtime role for CronForge (append-only audit tables, no DDL).
-- Idempotent across fresh PGlite instances and pre-provisioned PostgreSQL 18 clusters.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cf_app') THEN
    CREATE ROLE cf_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON SCHEMA public FROM cf_app;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO cf_app;
--> statement-breakpoint
-- Operational tables: standard DML (SELECT, INSERT, UPDATE, DELETE)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  roles,
  users,
  sessions,
  api_keys,
  sse_tickets,
  jobs,
  job_versions,
  job_runs,
  job_run_logs,
  job_dlq,
  job_dependencies,
  workflow_xcom,
  job_concurrency_locks,
  run_results,
  run_artifacts,
  state_outbox_events,
  state_transition_rules,
  kms_keys,
  secrets_vault,
  backups,
  allowed_mounts,
  webhooks,
  webhook_deliveries,
  system_settings,
  remote_agents,
  agent_enrollment_tokens,
  agent_dispatch_queue,
  agent_release_manifests,
  cluster_leases,
  rate_limit_buckets
TO cf_app;
--> statement-breakpoint
-- Cryptographic audit trail tables: strictly APPEND-ONLY (SELECT + INSERT only; UPDATE/DELETE/TRUNCATE denied)
REVOKE ALL ON TABLE audit_logs, audit_merkle_batches FROM cf_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE audit_logs, audit_merkle_batches TO cf_app;
--> statement-breakpoint
-- Migration tracking table: read-only for application runtime
REVOKE ALL ON TABLE schema_migrations FROM cf_app;
--> statement-breakpoint
GRANT SELECT ON TABLE schema_migrations TO cf_app;
--> statement-breakpoint
-- Sequences required for BIGSERIAL primary keys
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cf_app;
