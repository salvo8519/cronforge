import { bigserial, doublePrecision, index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export const jobs = pgTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description').notNull().default(''),
    tagsJson: text('tags_json').notNull().default('[]'),
    runtime: text('runtime').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    cronExpression: text('cron_expression').notNull(),
    timezone: text('timezone').notNull().default('Europe/Rome'),
    workingDir: text('working_dir'),
    timeoutSeconds: integer('timeout_seconds').notNull().default(30),
    maxRetries: integer('max_retries').notNull().default(0),
    retryBackoffSec: integer('retry_backoff_sec').notNull().default(5),
    concurrencyPolicy: text('concurrency_policy').notNull().default('FORBID_OVERLAP'),
    expectedExitCode: integer('expected_exit_code').notNull().default(0),
    secretKeysJson: text('secret_keys_json').notNull().default('[]'),
    isolationMode: text('isolation_mode').notNull().default('local'),
    containerImage: text('container_image'),
    memoryLimitMb: integer('memory_limit_mb').notNull().default(256),
    cpuLimit: doublePrecision('cpu_limit').notNull().default(0.5),
    networkMode: text('network_mode').notNull().default('none'),
    allowedMountIdsJson: text('allowed_mount_ids_json').notNull().default('[]'),
    targetAgentTag: text('target_agent_tag'),
    currentVersion: integer('current_version').notNull().default(1),
    scriptBody: text('script_body').notNull(),
    httpUrl: text('http_url'),
    httpMethod: text('http_method'),
    httpHeadersJson: text('http_headers_json').notNull().default('{}'),
    nextRunAt: timestamp('next_run_at', { withTimezone: true, mode: 'date' }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true, mode: 'date' }),
    lastRunStatus: text('last_run_status'),
    avgDurationMs: integer('avg_duration_ms').notNull().default(0),
    misfirePolicy: text('misfire_policy').notNull().default('SKIP'),
    misfireGraceSec: integer('misfire_grace_sec').notNull().default(60),
    holidayCalendar: text('holiday_calendar').notNull().default('none'),
    blackoutWindowsJson: text('blackout_windows_json').notNull().default('[]'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [index('idx_jobs_status_next_run').on(t.status, t.nextRunAt)]
);

export const jobVersions = pgTable(
  'job_versions',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    scriptBody: text('script_body').notNull(),
    scriptSha256: text('script_sha256').notNull(),
    changeNote: text('change_note').notNull().default(''),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [uniqueIndex('uq_job_versions_job_ver').on(t.jobId, t.version)]
);

export const jobRuns = pgTable(
  'job_runs',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    trigger: text('trigger').notNull(),
    status: text('status').notNull(),
    dryRun: integer('dry_run').notNull().default(0),
    exitCode: integer('exit_code'),
    durationMs: integer('duration_ms'),
    worker: text('worker').notNull(),
    executionMode: text('execution_mode').notNull().default('local-sandbox'),
    fallbackReason: text('fallback_reason'),
    agentId: text('agent_id'),
    pid: integer('pid'),
    attempt: integer('attempt').notNull().default(1),
    maxAttempts: integer('max_attempts').notNull().default(1),
    errorMessage: text('error_message'),
    envOverridesJson: text('env_overrides_json').notNull().default('{}'),
    workflowRunId: text('workflow_run_id'),
    correlationId: text('correlation_id'),
    callbackUrl: text('callback_url'),
    traceId: text('trace_id'),
    spanId: text('span_id'),
    logStorageBackend: text('log_storage_backend').notNull().default('db'),
    logObjectKey: text('log_object_key'),
    logCompressedBytes: integer('log_compressed_bytes'),
    logLineCount: integer('log_line_count'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    index('idx_job_runs_job_started').on(t.jobId, t.startedAt),
    index('idx_job_runs_status').on(t.status),
    index('idx_job_runs_started_status').on(t.startedAt, t.status),
    index('idx_job_runs_status_started').on(t.status, t.startedAt),
    index('idx_job_runs_workflow').on(t.workflowRunId),
    index('idx_job_runs_trace').on(t.traceId),
  ]
);

export const jobRunLogs = pgTable(
  'job_run_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => jobRuns.id, { onDelete: 'cascade' }),
    ts: timestamp('ts', { withTimezone: true, mode: 'date' }).notNull(),
    stream: text('stream').notNull(),
    line: text('line').notNull(),
  },
  (t) => [
    index('idx_job_run_logs_run').on(t.runId, t.id),
    index('idx_job_run_logs_ts').on(t.ts),
  ]
);

export const jobDlq = pgTable('job_dlq', {
  id: text('id').primaryKey(),
  runId: text('run_id')
    .notNull()
    .references(() => jobRuns.id, { onDelete: 'cascade' }),
  jobId: text('job_id')
    .notNull()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  exitCode: integer('exit_code'),
  errorCode: text('error_code').notNull(),
  errorSummary: text('error_summary').notNull(),
  envOverridesJson: text('env_overrides_json').notNull().default('{}'),
  replayed: integer('replayed').notNull().default(0),
  replayedRunId: text('replayed_run_id'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const jobDependencies = pgTable(
  'job_dependencies',
  {
    id: text('id').primaryKey(),
    parentJobId: text('parent_job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    childJobId: text('child_job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    condition: text('condition').notNull().default('ON_SUCCESS'),
    joinMode: text('join_mode').notNull().default('ALL_PARENTS'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [
    uniqueIndex('uq_job_deps_parent_child').on(t.parentJobId, t.childJobId),
    index('idx_job_deps_parent').on(t.parentJobId),
    index('idx_job_deps_child').on(t.childJobId),
  ]
);

export const workflowXcom = pgTable(
  'workflow_xcom',
  {
    id: text('id').primaryKey(),
    workflowRunId: text('workflow_run_id').notNull(),
    runId: text('run_id')
      .notNull()
      .references(() => jobRuns.id, { onDelete: 'cascade' }),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    valueType: text('value_type').notNull().default('string'),
    payloadJson: text('payload_json').notNull(),
    redacted: integer('redacted').notNull().default(0),
    storageBackend: text('storage_backend').notNull().default('db'),
    objectKey: text('object_key'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [
    uniqueIndex('uq_workflow_xcom_wf_job_key').on(t.workflowRunId, t.jobId, t.key),
    index('idx_workflow_xcom_wf').on(t.workflowRunId, t.createdAt),
    index('idx_workflow_xcom_run').on(t.runId),
  ]
);

export const jobConcurrencyLocks = pgTable('job_concurrency_locks', {
  jobId: text('job_id')
    .primaryKey()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  holderNodeId: text('holder_node_id').notNull(),
  acquiredAt: timestamp('acquired_at', { withTimezone: true, mode: 'date' }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
});
