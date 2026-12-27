CREATE TABLE "api_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"key_prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"scopes_json" text NOT NULL,
	"rate_limit_tier" text DEFAULT 'standard' NOT NULL,
	"created_by" text NOT NULL,
	"revoked" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"permissions_json" text NOT NULL,
	"is_system" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"csrf_token" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sse_tickets" (
	"ticket_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"scope" text NOT NULL,
	"run_id" text,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"full_name" text NOT NULL,
	"password_hash" text NOT NULL,
	"role_id" text NOT NULL,
	"active" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_login_at" timestamp with time zone,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "job_concurrency_locks" (
	"job_id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"holder_node_id" text NOT NULL,
	"acquired_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_dependencies" (
	"id" text PRIMARY KEY NOT NULL,
	"parent_job_id" text NOT NULL,
	"child_job_id" text NOT NULL,
	"condition" text DEFAULT 'ON_SUCCESS' NOT NULL,
	"join_mode" text DEFAULT 'ALL_PARENTS' NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_dlq" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"job_id" text NOT NULL,
	"exit_code" integer,
	"error_code" text NOT NULL,
	"error_summary" text NOT NULL,
	"env_overrides_json" text DEFAULT '{}' NOT NULL,
	"replayed" integer DEFAULT 0 NOT NULL,
	"replayed_run_id" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_run_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"stream" text NOT NULL,
	"line" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"version" integer NOT NULL,
	"trigger" text NOT NULL,
	"status" text NOT NULL,
	"dry_run" integer DEFAULT 0 NOT NULL,
	"exit_code" integer,
	"duration_ms" integer,
	"worker" text NOT NULL,
	"execution_mode" text DEFAULT 'local-sandbox' NOT NULL,
	"fallback_reason" text,
	"agent_id" text,
	"pid" integer,
	"attempt" integer DEFAULT 1 NOT NULL,
	"max_attempts" integer DEFAULT 1 NOT NULL,
	"error_message" text,
	"env_overrides_json" text DEFAULT '{}' NOT NULL,
	"workflow_run_id" text,
	"correlation_id" text,
	"callback_url" text,
	"trace_id" text,
	"span_id" text,
	"log_storage_backend" text DEFAULT 'db' NOT NULL,
	"log_object_key" text,
	"log_compressed_bytes" integer,
	"log_line_count" integer,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "job_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"version" integer NOT NULL,
	"script_body" text NOT NULL,
	"script_sha256" text NOT NULL,
	"change_note" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"tags_json" text DEFAULT '[]' NOT NULL,
	"runtime" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"cron_expression" text NOT NULL,
	"timezone" text DEFAULT 'Europe/Rome' NOT NULL,
	"working_dir" text,
	"timeout_seconds" integer DEFAULT 30 NOT NULL,
	"max_retries" integer DEFAULT 0 NOT NULL,
	"retry_backoff_sec" integer DEFAULT 5 NOT NULL,
	"concurrency_policy" text DEFAULT 'FORBID_OVERLAP' NOT NULL,
	"expected_exit_code" integer DEFAULT 0 NOT NULL,
	"secret_keys_json" text DEFAULT '[]' NOT NULL,
	"isolation_mode" text DEFAULT 'local' NOT NULL,
	"container_image" text,
	"memory_limit_mb" integer DEFAULT 256 NOT NULL,
	"cpu_limit" double precision DEFAULT 0.5 NOT NULL,
	"network_mode" text DEFAULT 'none' NOT NULL,
	"allowed_mount_ids_json" text DEFAULT '[]' NOT NULL,
	"target_agent_tag" text,
	"current_version" integer DEFAULT 1 NOT NULL,
	"script_body" text NOT NULL,
	"http_url" text,
	"http_method" text,
	"http_headers_json" text DEFAULT '{}' NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_run_status" text,
	"avg_duration_ms" integer DEFAULT 0 NOT NULL,
	"misfire_policy" text DEFAULT 'SKIP' NOT NULL,
	"misfire_grace_sec" integer DEFAULT 60 NOT NULL,
	"holiday_calendar" text DEFAULT 'none' NOT NULL,
	"blackout_windows_json" text DEFAULT '[]' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "jobs_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "workflow_xcom" (
	"id" text PRIMARY KEY NOT NULL,
	"workflow_run_id" text NOT NULL,
	"run_id" text NOT NULL,
	"job_id" text NOT NULL,
	"key" text NOT NULL,
	"value_type" text DEFAULT 'string' NOT NULL,
	"payload_json" text NOT NULL,
	"redacted" integer DEFAULT 0 NOT NULL,
	"storage_backend" text DEFAULT 'db' NOT NULL,
	"object_key" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_dispatch_queue" (
	"run_id" text PRIMARY KEY NOT NULL,
	"agent_id" text,
	"target_tag" text NOT NULL,
	"transport_channel" text DEFAULT 'https-sse' NOT NULL,
	"payload_ciphertext" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_enrollment_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"tags_json" text DEFAULT '[]' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_enrollment_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "agent_release_manifests" (
	"id" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"platform" text DEFAULT 'all' NOT NULL,
	"arch" text DEFAULT 'all' NOT NULL,
	"download_url" text NOT NULL,
	"sha256" text NOT NULL,
	"signature_hex" text NOT NULL,
	"ed25519_signature" text,
	"public_key_id" text,
	"notes" text DEFAULT '' NOT NULL,
	"mandatory" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cluster_leases" (
	"lease_name" text PRIMARY KEY NOT NULL,
	"holder_id" text NOT NULL,
	"acquired_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rate_limit_buckets" (
	"bucket_key" text PRIMARY KEY NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"window_reset_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remote_agents" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"tags_json" text DEFAULT '[]' NOT NULL,
	"os_platform" text DEFAULT 'linux' NOT NULL,
	"arch" text DEFAULT 'x64' NOT NULL,
	"runner_version" text DEFAULT '1.0.0' NOT NULL,
	"transport_mode" text DEFAULT 'https-sse' NOT NULL,
	"status" text DEFAULT 'OFFLINE' NOT NULL,
	"max_concurrent_jobs" integer DEFAULT 2 NOT NULL,
	"target_version" text,
	"update_status" text DEFAULT 'UP_TO_DATE' NOT NULL,
	"client_cert_fingerprint" text,
	"mtls_verified" integer DEFAULT 0 NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "remote_agents_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "system_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value_json" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"webhook_id" text NOT NULL,
	"event" text NOT NULL,
	"status_code" integer,
	"success" integer DEFAULT 0 NOT NULL,
	"response_preview" text DEFAULT '' NOT NULL,
	"signature_header" text NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"payload_json" text,
	"attempt_count" integer DEFAULT 1 NOT NULL,
	"max_attempts" integer DEFAULT 4 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"events_json" text NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"kms_key_version" integer NOT NULL,
	"enabled" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_artifacts" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"job_id" text NOT NULL,
	"name" text NOT NULL,
	"mime_type" text DEFAULT 'application/octet-stream' NOT NULL,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"sha256" text NOT NULL,
	"storage_backend" text DEFAULT 'db' NOT NULL,
	"object_key" text NOT NULL,
	"payload_bytes" "bytea",
	"download_count" integer DEFAULT 0 NOT NULL,
	"last_downloaded_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_results" (
	"run_id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"correlation_id" text,
	"idempotency_key" text,
	"schema_version" text DEFAULT 'cronforge.result.v1' NOT NULL,
	"data_schema" text,
	"result_state" text DEFAULT 'PENDING' NOT NULL,
	"summary" text,
	"output_json" text,
	"output_sha256" text,
	"include_output_in_callback" integer DEFAULT 0 NOT NULL,
	"fetched_count" integer DEFAULT 0 NOT NULL,
	"first_fetched_at" timestamp with time zone,
	"last_fetched_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" text,
	"ack_note" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "state_outbox_events" (
	"id" text PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"schema_version" text DEFAULT 'cronforge.event.v1' NOT NULL,
	"run_id" text,
	"job_id" text,
	"correlation_id" text,
	"from_state" text,
	"to_state" text NOT NULL,
	"payload_json" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"dispatched_sinks_json" text DEFAULT '[]' NOT NULL,
	"last_error" text,
	"dispatched_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "state_transition_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"enabled" integer DEFAULT 1 NOT NULL,
	"event_type" text NOT NULL,
	"job_id_filter" text,
	"tag_filter" text,
	"condition_json" text,
	"action_type" text NOT NULL,
	"action_config_json" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allowed_mounts" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"host_path" text NOT NULL,
	"container_path" text NOT NULL,
	"access_mode" text DEFAULT 'ro' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"enabled" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"actor_id" text NOT NULL,
	"actor_email" text NOT NULL,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text NOT NULL,
	"details_json" text NOT NULL,
	"ip_address" text NOT NULL,
	"prev_hash" text NOT NULL,
	"record_hash" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_merkle_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"first_audit_id" bigint NOT NULL,
	"last_audit_id" bigint NOT NULL,
	"leaf_count" integer NOT NULL,
	"merkle_root" text NOT NULL,
	"prev_batch_hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backups" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"checksum_sha256" text NOT NULL,
	"kms_key_version" integer NOT NULL,
	"size_bytes" integer NOT NULL,
	"payload_ciphertext" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kms_keys" (
	"version" integer PRIMARY KEY NOT NULL,
	"salt_hex" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"rotated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "secrets_vault" (
	"id" text PRIMARY KEY NOT NULL,
	"key_name" text NOT NULL,
	"scope" text DEFAULT 'global' NOT NULL,
	"job_id" text,
	"description" text DEFAULT '' NOT NULL,
	"ciphertext" text NOT NULL,
	"kms_key_version" integer NOT NULL,
	"created_by" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sse_tickets" ADD CONSTRAINT "sse_tickets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_concurrency_locks" ADD CONSTRAINT "job_concurrency_locks_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_dependencies" ADD CONSTRAINT "job_dependencies_parent_job_id_jobs_id_fk" FOREIGN KEY ("parent_job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_dependencies" ADD CONSTRAINT "job_dependencies_child_job_id_jobs_id_fk" FOREIGN KEY ("child_job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_dlq" ADD CONSTRAINT "job_dlq_run_id_job_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."job_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_dlq" ADD CONSTRAINT "job_dlq_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_run_logs" ADD CONSTRAINT "job_run_logs_run_id_job_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."job_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_runs" ADD CONSTRAINT "job_runs_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_versions" ADD CONSTRAINT "job_versions_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_xcom" ADD CONSTRAINT "workflow_xcom_run_id_job_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."job_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_xcom" ADD CONSTRAINT "workflow_xcom_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_dispatch_queue" ADD CONSTRAINT "agent_dispatch_queue_run_id_job_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."job_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_artifacts" ADD CONSTRAINT "run_artifacts_run_id_job_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."job_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_artifacts" ADD CONSTRAINT "run_artifacts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_results" ADD CONSTRAINT "run_results_run_id_job_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."job_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_results" ADD CONSTRAINT "run_results_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secrets_vault" ADD CONSTRAINT "secrets_vault_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_sessions_expires" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_sse_tickets_expires" ON "sse_tickets" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_job_deps_parent_child" ON "job_dependencies" USING btree ("parent_job_id","child_job_id");--> statement-breakpoint
CREATE INDEX "idx_job_deps_parent" ON "job_dependencies" USING btree ("parent_job_id");--> statement-breakpoint
CREATE INDEX "idx_job_deps_child" ON "job_dependencies" USING btree ("child_job_id");--> statement-breakpoint
CREATE INDEX "idx_job_run_logs_run" ON "job_run_logs" USING btree ("run_id","id");--> statement-breakpoint
CREATE INDEX "idx_job_run_logs_ts" ON "job_run_logs" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "idx_job_runs_job_started" ON "job_runs" USING btree ("job_id","started_at");--> statement-breakpoint
CREATE INDEX "idx_job_runs_status" ON "job_runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_job_runs_started_status" ON "job_runs" USING btree ("started_at","status");--> statement-breakpoint
CREATE INDEX "idx_job_runs_status_started" ON "job_runs" USING btree ("status","started_at");--> statement-breakpoint
CREATE INDEX "idx_job_runs_workflow" ON "job_runs" USING btree ("workflow_run_id");--> statement-breakpoint
CREATE INDEX "idx_job_runs_trace" ON "job_runs" USING btree ("trace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_job_versions_job_ver" ON "job_versions" USING btree ("job_id","version");--> statement-breakpoint
CREATE INDEX "idx_jobs_status_next_run" ON "jobs" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_workflow_xcom_wf_job_key" ON "workflow_xcom" USING btree ("workflow_run_id","job_id","key");--> statement-breakpoint
CREATE INDEX "idx_workflow_xcom_wf" ON "workflow_xcom" USING btree ("workflow_run_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_workflow_xcom_run" ON "workflow_xcom" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "idx_agent_dispatch_status_tag" ON "agent_dispatch_queue" USING btree ("status","target_tag");--> statement-breakpoint
CREATE INDEX "idx_webhook_deliveries_retry" ON "webhook_deliveries" USING btree ("success","next_retry_at");--> statement-breakpoint
CREATE INDEX "idx_run_artifacts_run" ON "run_artifacts" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_run_results_correlation" ON "run_results" USING btree ("correlation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_run_results_idempotency" ON "run_results" USING btree ("job_id","idempotency_key") WHERE "run_results"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_run_results_state" ON "run_results" USING btree ("result_state","expires_at");--> statement-breakpoint
CREATE INDEX "idx_state_outbox_status" ON "state_outbox_events" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "idx_state_outbox_run" ON "state_outbox_events" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_state_rules_event" ON "state_transition_rules" USING btree ("enabled","event_type");--> statement-breakpoint
CREATE INDEX "idx_audit_logs_ts_id" ON "audit_logs" USING btree ("ts","id");--> statement-breakpoint
CREATE INDEX "idx_audit_merkle_last" ON "audit_merkle_batches" USING btree ("last_audit_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_secrets_vault_name_scope_job" ON "secrets_vault" USING btree ("key_name","scope","job_id");