import { bigint, bigserial, index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { jobs } from './jobs.js';

export const kmsKeys = pgTable('kms_keys', {
  version: integer('version').primaryKey(),
  saltHex: text('salt_hex').notNull(),
  status: text('status').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  rotatedAt: timestamp('rotated_at', { withTimezone: true, mode: 'date' }),
});

export const secretsVault = pgTable(
  'secrets_vault',
  {
    id: text('id').primaryKey(),
    keyName: text('key_name').notNull(),
    scope: text('scope').notNull().default('global'),
    jobId: text('job_id').references(() => jobs.id, { onDelete: 'cascade' }),
    description: text('description').notNull().default(''),
    ciphertext: text('ciphertext').notNull(),
    kmsKeyVersion: integer('kms_key_version').notNull(),
    createdBy: text('created_by').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [uniqueIndex('uq_secrets_vault_name_scope_job').on(t.keyName, t.scope, t.jobId)]
);

// Append-only for cf_app (INSERT + SELECT only; UPDATE/DELETE revoked at DB role level)
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    ts: timestamp('ts', { withTimezone: true, mode: 'date' }).notNull(),
    actorId: text('actor_id').notNull(),
    actorEmail: text('actor_email').notNull(),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    detailsJson: text('details_json').notNull(),
    ipAddress: text('ip_address').notNull(),
    prevHash: text('prev_hash').notNull(),
    recordHash: text('record_hash').notNull(),
  },
  (t) => [index('idx_audit_logs_ts_id').on(t.ts, t.id)]
);

// Append-only for cf_app (INSERT + SELECT only; UPDATE/DELETE revoked at DB role level)
export const auditMerkleBatches = pgTable(
  'audit_merkle_batches',
  {
    id: text('id').primaryKey(),
    firstAuditId: bigint('first_audit_id', { mode: 'number' }).notNull(),
    lastAuditId: bigint('last_audit_id', { mode: 'number' }).notNull(),
    leafCount: integer('leaf_count').notNull(),
    merkleRoot: text('merkle_root').notNull(),
    prevBatchHash: text('prev_batch_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [index('idx_audit_merkle_last').on(t.lastAuditId)]
);

export const backups = pgTable('backups', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  checksumSha256: text('checksum_sha256').notNull(),
  kmsKeyVersion: integer('kms_key_version').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  payloadCiphertext: text('payload_ciphertext').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
});

export const allowedMounts = pgTable('allowed_mounts', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  hostPath: text('host_path').notNull(),
  containerPath: text('container_path').notNull(),
  accessMode: text('access_mode').notNull().default('ro'),
  description: text('description').notNull().default(''),
  enabled: integer('enabled').notNull().default(1),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
});
