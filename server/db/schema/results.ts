import { sql } from 'drizzle-orm';
import { bigint, customType, index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { jobRuns, jobs } from './jobs.js';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const runResults = pgTable(
  'run_results',
  {
    runId: text('run_id')
      .primaryKey()
      .references(() => jobRuns.id, { onDelete: 'cascade' }),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    correlationId: text('correlation_id'),
    idempotencyKey: text('idempotency_key'),
    schemaVersion: text('schema_version').notNull().default('cronforge.result.v1'),
    dataSchema: text('data_schema'),
    resultState: text('result_state').notNull().default('PENDING'),
    summary: text('summary'),
    outputJson: text('output_json'),
    outputSha256: text('output_sha256'),
    includeOutputInCallback: integer('include_output_in_callback').notNull().default(0),
    fetchedCount: integer('fetched_count').notNull().default(0),
    firstFetchedAt: timestamp('first_fetched_at', { withTimezone: true, mode: 'date' }),
    lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true, mode: 'date' }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true, mode: 'date' }),
    acknowledgedBy: text('acknowledged_by'),
    ackNote: text('ack_note'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [
    index('idx_run_results_correlation').on(t.correlationId, t.createdAt),
    uniqueIndex('idx_run_results_idempotency')
      .on(t.jobId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    // Restored v5 index previously missing on PostgreSQL
    index('idx_run_results_state').on(t.resultState, t.expiresAt),
  ]
);

export const runArtifacts = pgTable(
  'run_artifacts',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => jobRuns.id, { onDelete: 'cascade' }),
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    mimeType: text('mime_type').notNull().default('application/octet-stream'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
    sha256: text('sha256').notNull(),
    storageBackend: text('storage_backend').notNull().default('db'),
    objectKey: text('object_key').notNull(),
    payloadBytes: bytea('payload_bytes'),
    downloadCount: integer('download_count').notNull().default(0),
    lastDownloadedAt: timestamp('last_downloaded_at', { withTimezone: true, mode: 'date' }),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [index('idx_run_artifacts_run').on(t.runId, t.createdAt)]
);

export const stateOutboxEvents = pgTable(
  'state_outbox_events',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull(),
    schemaVersion: text('schema_version').notNull().default('cronforge.event.v1'),
    runId: text('run_id'),
    jobId: text('job_id'),
    correlationId: text('correlation_id'),
    fromState: text('from_state'),
    toState: text('to_state').notNull(),
    payloadJson: text('payload_json').notNull(),
    status: text('status').notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    dispatchedSinksJson: text('dispatched_sinks_json').notNull().default('[]'),
    lastError: text('last_error'),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [
    index('idx_state_outbox_status').on(t.status, t.createdAt),
    // Restored v5 index previously missing on PostgreSQL
    index('idx_state_outbox_run').on(t.runId, t.createdAt),
  ]
);

export const stateTransitionRules = pgTable(
  'state_transition_rules',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    enabled: integer('enabled').notNull().default(1),
    eventType: text('event_type').notNull(),
    jobIdFilter: text('job_id_filter'),
    tagFilter: text('tag_filter'),
    conditionJson: text('condition_json'),
    actionType: text('action_type').notNull(),
    actionConfigJson: text('action_config_json').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [
    // Restored v5 index previously missing on PostgreSQL
    index('idx_state_rules_event').on(t.enabled, t.eventType),
  ]
);
