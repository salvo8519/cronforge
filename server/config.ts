import path from 'node:path';
import { z } from 'zod';

const boolFlag = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((v) => {
    if (typeof v === 'boolean') return v;
    if (!v) return false;
    return v === '1' || v.toLowerCase() === 'true' || v.toLowerCase() === 'yes';
  });

const optionalNonEmpty = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined));

export const serverConfigSchema = z.object({
  nodeEnv: z.enum(['development', 'production', 'test']).default('development'),
  port: z.coerce.number().int().min(0).max(65535).default(3000),
  logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),

  // Process role & HA clustering
  role: z.enum(['all', 'api', 'scheduler', 'worker', 'control-plane']).default('all'),
  instanceId: optionalNonEmpty,

  // Database (PostgreSQL 18 via PGlite or node-postgres)
  databaseUrl: optionalNonEmpty,
  databaseAdminUrl: optionalNonEmpty,
  dataDir: z.string().default(path.resolve(process.cwd(), 'data', 'pg18')),
  migrateOnStart: boolFlag,
  pgPoolMax: z.coerce.number().int().min(1).max(200).default(20),
  pgIdleTimeoutMs: z.coerce.number().int().min(1000).default(30_000),
  pgConnectTimeoutMs: z.coerce.number().int().min(1000).default(5_000),

  // Security & encryption
  masterKey: optionalNonEmpty,
  adminEmail: z.string().email().default('admin@cronforge.io'),
  adminPassword: optionalNonEmpty,
  demoMode: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined) return true;
      if (typeof v === 'boolean') return v;
      return v !== '0' && v.toLowerCase() !== 'false';
    }),
  seedLocale: z.enum(['en', 'it']).default('it'),
  corsOrigin: optionalNonEmpty,
  allowPrivateWebhooks: boolFlag,
  agentHmacSecret: optionalNonEmpty,
  publicUrl: optionalNonEmpty,

  // Runner & sandbox
  rustRunnerPath: optionalNonEmpty,
  sandboxDefaultIsolation: z.enum(['host', 'docker']).default('host'),
  sandboxDefaultImage: z.string().default('alpine:3.20'),

  // High-scale optional dependencies (NATS JetStream & Garage S3)
  natsUrl: optionalNonEmpty,
  natsToken: optionalNonEmpty,
  natsUser: optionalNonEmpty,
  natsPass: optionalNonEmpty,
  garageEndpoint: optionalNonEmpty,
  garageRegion: z.string().default('garage'),
  garageBucket: z.string().default('cronforge-artifacts'),
  garageAccessKey: optionalNonEmpty,
  garageSecretKey: optionalNonEmpty,

  // Telemetry & scheduler tuning
  otlpEndpoint: optionalNonEmpty,
  schedulerPollMs: z.coerce.number().int().min(250).max(60_000).default(5000),
  leaseTtlSec: z.coerce.number().int().min(5).max(300).default(30),
  logBatchFlushMs: z.coerce.number().int().min(50).max(10_000).default(500),
  logBatchMaxLines: z.coerce.number().int().min(10).max(5000).default(200),
});

export type ServerConfig = z.infer<typeof serverConfigSchema>;

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const normalizedRole = env.CRONFORGE_ROLE?.trim().toLowerCase();
  const parsed = serverConfigSchema.safeParse({
    nodeEnv: env.NODE_ENV === 'production' || env.NODE_ENV === 'test' ? env.NODE_ENV : 'development',
    port: env.PORT ?? 3000,
    logLevel: env.LOG_LEVEL,
    role: normalizedRole === 'control-plane' ? 'all' : normalizedRole || 'all',
    instanceId: env.CRONFORGE_INSTANCE_ID ?? env.HOSTNAME,
    databaseUrl: env.DATABASE_URL,
    databaseAdminUrl: env.DATABASE_ADMIN_URL ?? env.DATABASE_URL,
    dataDir: env.CRONFORGE_DATA_DIR || path.resolve(process.cwd(), 'data', 'pg18'),
    migrateOnStart: env.MIGRATE_ON_START ?? (env.DATABASE_URL ? 'false' : 'true'),
    pgPoolMax: env.PG_POOL_MAX ?? 20,
    pgIdleTimeoutMs: env.PG_IDLE_TIMEOUT_MS ?? 30_000,
    pgConnectTimeoutMs: env.PG_CONNECT_TIMEOUT_MS ?? 5_000,
    masterKey: env.CRONFORGE_MASTER_KEY,
    adminEmail: env.CRONFORGE_ADMIN_EMAIL || 'admin@cronforge.io',
    adminPassword: env.CRONFORGE_ADMIN_PASSWORD,
    demoMode: env.CRONFORGE_DEMO_MODE,
    seedLocale: env.CRONFORGE_SEED_LOCALE?.toLowerCase() === 'en' ? 'en' : 'it',
    corsOrigin: env.CRONFORGE_CORS_ORIGIN,
    allowPrivateWebhooks: env.CRONFORGE_ALLOW_PRIVATE_WEBHOOKS,
    agentHmacSecret: env.CRONFORGE_AGENT_HMAC_SECRET,
    publicUrl: env.CRONFORGE_PUBLIC_URL,
    rustRunnerPath: env.CRONFORGE_RUST_RUNNER_PATH,
    sandboxDefaultIsolation: env.CRONFORGE_SANDBOX_DEFAULT === 'docker' ? 'docker' : 'host',
    sandboxDefaultImage: env.CRONFORGE_SANDBOX_IMAGE || 'alpine:3.20',
    natsUrl: env.CRONFORGE_NATS_URL ?? env.NATS_URL,
    natsToken: env.CRONFORGE_NATS_TOKEN ?? env.NATS_TOKEN,
    natsUser: env.CRONFORGE_NATS_USER ?? env.NATS_USER,
    natsPass: env.CRONFORGE_NATS_PASS ?? env.NATS_PASS,
    garageEndpoint: env.CRONFORGE_GARAGE_ENDPOINT ?? env.GARAGE_ENDPOINT,
    garageRegion: env.CRONFORGE_GARAGE_REGION ?? env.GARAGE_REGION ?? 'garage',
    garageBucket: env.CRONFORGE_GARAGE_BUCKET ?? env.GARAGE_BUCKET ?? 'cronforge-artifacts',
    garageAccessKey: env.CRONFORGE_GARAGE_ACCESS_KEY ?? env.GARAGE_ACCESS_KEY,
    garageSecretKey: env.CRONFORGE_GARAGE_SECRET_KEY ?? env.GARAGE_SECRET_KEY,
    otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
    schedulerPollMs: env.CRONFORGE_SCHEDULER_POLL_MS ?? 5000,
    leaseTtlSec: env.CRONFORGE_LEASE_TTL_SEC ?? 30,
    logBatchFlushMs: env.CRONFORGE_LOG_BATCH_FLUSH_MS ?? 500,
    logBatchMaxLines: env.CRONFORGE_LOG_BATCH_MAX_LINES ?? 200,
  });

  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid CronForge configuration: ${issues}`);
  }

  return parsed.data;
}

let cachedConfig: ServerConfig | null = null;

export function getServerConfig(): ServerConfig {
  if (!cachedConfig) {
    cachedConfig = loadServerConfig(process.env);
  }
  return cachedConfig;
}

export function resetServerConfigCache(): void {
  cachedConfig = null;
}
