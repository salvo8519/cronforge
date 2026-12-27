import { integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Typed reference to the migration tracking table bootstrapped by server/db/migrate.ts.
 * Kept outside server/db/schema/index.ts so drizzle-kit does not attempt to recreate it.
 */
export const schemaMigrations = pgTable('schema_migrations', {
  version: integer('version').primaryKey(),
  name: text('name').notNull(),
  checksumSha256: text('checksum_sha256').notNull(),
  dialect: text('dialect').notNull().default('postgres'),
  executionMs: integer('execution_ms').notNull().default(0),
  appliedAt: timestamp('applied_at', { withTimezone: true, mode: 'date' }).notNull(),
});
