import { bigint, index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { jobRuns } from './jobs.js';

export const webhooks = pgTable('webhooks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  eventsJson: text('events_json').notNull(),
  secretCiphertext: text('secret_ciphertext').notNull(),
  kmsKeyVersion: integer('kms_key_version').notNull(),
  enabled: integer('enabled').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    webhookId: text('webhook_id')
      .notNull()
      .references(() => webhooks.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    statusCode: integer('status_code'),
    success: integer('success').notNull().default(0),
    responsePreview: text('response_preview').notNull().default(''),
    signatureHeader: text('signature_header').notNull(),
    durationMs: integer('duration_ms').notNull().default(0),
    payloadJson: text('payload_json'),
    attemptCount: integer('attempt_count').notNull().default(1),
    maxAttempts: integer('max_attempts').notNull().default(4),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [index('idx_webhook_deliveries_retry').on(t.success, t.nextRetryAt)]
);

export const systemSettings = pgTable('system_settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const remoteAgents = pgTable('remote_agents', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  tokenPrefix: text('token_prefix').notNull(),
  tagsJson: text('tags_json').notNull().default('[]'),
  osPlatform: text('os_platform').notNull().default('linux'),
  arch: text('arch').notNull().default('x64'),
  runnerVersion: text('runner_version').notNull().default('1.0.0'),
  transportMode: text('transport_mode').notNull().default('https-sse'),
  status: text('status').notNull().default('OFFLINE'),
  maxConcurrentJobs: integer('max_concurrent_jobs').notNull().default(2),
  targetVersion: text('target_version'),
  updateStatus: text('update_status').notNull().default('UP_TO_DATE'),
  clientCertFingerprint: text('client_cert_fingerprint'),
  mtlsVerified: integer('mtls_verified').notNull().default(0),
  lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const agentEnrollmentTokens = pgTable('agent_enrollment_tokens', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  tokenPrefix: text('token_prefix').notNull(),
  tagsJson: text('tags_json').notNull().default('[]'),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true, mode: 'date' }),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const agentDispatchQueue = pgTable(
  'agent_dispatch_queue',
  {
    runId: text('run_id')
      .primaryKey()
      .references(() => jobRuns.id, { onDelete: 'cascade' }),
    agentId: text('agent_id'),
    targetTag: text('target_tag').notNull(),
    transportChannel: text('transport_channel').notNull().default('https-sse'),
    payloadCiphertext: text('payload_ciphertext').notNull(),
    status: text('status').notNull().default('PENDING'),
    claimedAt: timestamp('claimed_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [index('idx_agent_dispatch_status_tag').on(t.status, t.targetTag)]
);

export const agentReleaseManifests = pgTable('agent_release_manifests', {
  id: text('id').primaryKey(),
  version: text('version').notNull(),
  platform: text('platform').notNull().default('all'),
  arch: text('arch').notNull().default('all'),
  downloadUrl: text('download_url').notNull(),
  sha256: text('sha256').notNull(),
  signatureHex: text('signature_hex').notNull(),
  ed25519Signature: text('ed25519_signature'),
  publicKeyId: text('public_key_id'),
  notes: text('notes').notNull().default(''),
  mandatory: integer('mandatory').notNull().default(0),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const clusterLeases = pgTable('cluster_leases', {
  leaseName: text('lease_name').primaryKey(),
  holderId: text('holder_id').notNull(),
  acquiredAt: timestamp('acquired_at', { withTimezone: true, mode: 'date' }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const rateLimitBuckets = pgTable('rate_limit_buckets', {
  bucketKey: text('bucket_key').primaryKey(),
  count: integer('count').notNull().default(0),
  windowResetAt: bigint('window_reset_at', { mode: 'number' }).notNull(),
});
