import { z } from 'zod';
import { ALL_PERMISSIONS, DEFAULT_SANDBOX_IMAGES } from './types.js';
import { CRONFORGE_RELEASE_TAG } from './version.js';

export const JOB_RUNTIMES = [
  'bash',
  'python3',
  'node',
  'powershell',
  'http',
  'native_files',
  'native_sftp',
  'native_email',
] as const;

const envOverridesSchema = z.record(
  z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'Invalid environment variable key'),
  z.string().max(16_384)
);

// ==================== AUTH & USERS ====================
export const loginSchema = z.object({
  email: z.string().trim().email('Valid email address is required').max(254),
  password: z.string().min(1, 'Password is required').max(256),
});

export const demoLoginSchema = z.object({
  role: z.enum(['platform_admin', 'job_operator', 'auditor']).default('platform_admin'),
});

export const createUserSchema = z.object({
  email: z.string().trim().email('Valid email address is required').max(254),
  fullName: z.string().trim().min(1, 'Full name is required').max(120),
  roleId: z.string().trim().min(1).max(64).default('job_operator'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(256),
});

export const updateUserSchema = z.object({
  roleId: z.string().trim().min(1).max(64).optional(),
  active: z.boolean().optional(),
});

const permissionEnum = z.enum(ALL_PERMISSIONS as unknown as [string, ...string[]]);

export const createRoleSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,47}$/, 'Role ID must start with a letter and use lowercase letters, numbers, or underscores (2-48 chars)')
    .optional(),
  name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(80),
  description: z.string().trim().max(280).default(''),
  permissions: z.array(permissionEnum).max(ALL_PERMISSIONS.length).default([]),
});

export const updateRoleSchema = z
  .object({
    name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(80).optional(),
    description: z.string().trim().max(280).optional(),
    permissions: z.array(permissionEnum).max(ALL_PERMISSIONS.length).optional(),
  })
  .refine((v) => v.name !== undefined || v.description !== undefined || v.permissions !== undefined, {
    message: 'At least one field (name, description, or permissions) must be provided',
  });

export const blackoutWindowSchema = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(120),
  type: z.enum(['date', 'date_range', 'daily_window', 'weekdays']),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  weekdays: z.array(z.coerce.number().int().min(0).max(6)).max(7).optional(),
});

// ==================== JOBS, RUNS & SCHEDULER ====================
export const jobCreateSchema = z.object({
  name: z.string().trim().min(1, 'Job name is required').max(140),
  slug: z.string().trim().max(80).optional(),
  description: z.string().max(1000).optional(),
  tags: z.array(z.string().trim().min(1).max(48)).max(20).optional(),
  runtime: z.enum(JOB_RUNTIMES).default('bash'),
  status: z.enum(['ACTIVE', 'PAUSED']).optional(),
  cronExpression: z.string().trim().min(5).max(128).default('*/15 * * * *'),
  timezone: z.string().trim().min(1).max(64).default('Europe/Rome'),
  workingDir: z.string().trim().max(512).nullable().optional(),
  timeoutSeconds: z.coerce.number().int().min(1).max(3600).default(30),
  maxRetries: z.coerce.number().int().min(0).max(10).default(0),
  retryBackoffSec: z.coerce.number().int().min(1).max(300).default(5),
  concurrencyPolicy: z.enum(['FORBID_OVERLAP', 'ALLOW', 'REPLACE']).default('FORBID_OVERLAP'),
  misfirePolicy: z.enum(['SKIP', 'RUN_ONCE', 'CATCH_UP']).default('SKIP'),
  misfireGraceSec: z.coerce.number().int().min(15).max(86400).default(60),
  holidayCalendar: z.enum(['none', 'IT', 'US', 'EU']).default('none'),
  blackoutWindows: z.array(blackoutWindowSchema).max(50).optional(),
  expectedExitCode: z.coerce.number().int().min(-255).max(255).default(0),
  secretKeys: z.array(z.string().trim().min(1).max(64)).max(64).optional(),
  isolationMode: z.enum(['local', 'docker']).default('local'),
  containerImage: z.string().trim().max(256).nullable().optional(),
  memoryLimitMb: z.coerce.number().int().min(64).max(16384).default(256),
  cpuLimit: z.coerce.number().min(0.1).max(16).default(0.5),
  networkMode: z.enum(['none', 'bridge']).default('none'),
  allowedMountIds: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  targetAgentTag: z.string().trim().max(64).nullable().optional(),
  scriptBody: z.string().max(524_288).default(''),
  httpUrl: z.string().trim().max(2048).nullable().optional(),
  httpMethod: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).nullable().optional(),
  httpHeaders: z.record(z.string().max(128), z.string().max(4096)).optional(),
  changeNote: z.string().trim().max(256).optional(),
});

export const jobUpdateSchema = jobCreateSchema.partial().extend({
  status: z.enum(['ACTIVE', 'PAUSED', 'RUNNING', 'FAILING']).optional(),
});

export const jobRollbackSchema = z.object({
  version: z.coerce.number().int().min(1),
});

export const jobRunTriggerSchema = z.object({
  dryRun: z.boolean().optional(),
  envOverrides: envOverridesSchema.optional(),
  workflowRunId: z.string().trim().max(128).optional(),
  correlationId: z.string().trim().max(128).optional(),
});

export const dispatchJobSchema = z.object({
  dryRun: z.boolean().optional(),
  correlationId: z.string().trim().max(128).optional(),
  idempotencyKey: z.string().trim().max(128).optional(),
  workflowRunId: z.string().trim().max(128).optional(),
  callbackUrl: z.string().trim().url().max(1024).optional(),
  dataSchema: z.string().trim().max(128).optional(),
  resultTtlSeconds: z.coerce.number().int().min(60).max(30 * 24 * 3600).optional(),
  includeOutputInCallback: z.boolean().optional(),
  envOverrides: envOverridesSchema.optional(),
});

export const resultAckSchema = z.object({
  note: z.string().trim().max(512).optional(),
});

export const artifactUploadSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Artifact name is required')
    .max(180)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Artifact name must contain only alphanumeric, dot, underscore, or hyphen characters'),
  mimeType: z
    .string()
    .trim()
    .min(3)
    .max(128)
    .regex(
      /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i,
      'mimeType must be a valid MIME type (e.g. application/json, text/csv)'
    )
    .default('application/octet-stream'),
  contentBase64: z.string().min(1, 'contentBase64 is required').max(14_000_000),
  ttlSeconds: z.coerce.number().int().min(60).max(30 * 24 * 3600).optional(),
});

export const stateTransitionRuleCreateSchema = z.object({
  name: z.string().trim().min(2, 'Rule name is required').max(120),
  enabled: z.boolean().default(true),
  eventType: z.enum([
    '*',
    'run.queued',
    'run.started',
    'run.succeeded',
    'run.failed',
    'run.timed_out',
    'run.killed',
    'result.ready',
    'result.consumed',
    'result.expired',
  ]),
  jobIdFilter: z.string().trim().max(128).nullable().optional(),
  tagFilter: z.string().trim().max(64).nullable().optional(),
  condition: z
    .object({
      field: z.string().trim().min(1).max(128),
      operator: z.enum(['==', '!=', '>', '>=', '<', '<=', 'exists', 'contains']),
      value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
    })
    .nullable()
    .optional(),
  actionType: z.enum(['TRIGGER_JOB', 'WEBHOOK_PUSH', 'AUDIT_NOTE']),
  actionConfig: z.record(z.string(), z.unknown()),
});

export const cronPreviewSchema = z.object({
  expression: z.string().trim().min(1).max(128),
  timezone: z.string().trim().min(1).max(64).default('Europe/Rome'),
  count: z.coerce.number().int().min(1).max(10).default(5),
  holidayCalendar: z.enum(['none', 'IT', 'US', 'EU']).default('none'),
  blackoutWindows: z.array(blackoutWindowSchema).max(50).optional(),
});

export const schedulerStateSchema = z.object({
  enabled: z.boolean(),
  pollIntervalSec: z.coerce.number().int().min(5).max(300).default(10),
});

// ==================== DLQ, SECRETS, WEBHOOKS, API KEYS ====================
export const dlqReplaySchema = z.object({
  envOverrides: envOverridesSchema.optional(),
});

export const dlqBulkReplaySchema = z.object({
  ids: z.array(z.string().trim().min(1).max(64)).min(1).max(50),
});

export const secretUpsertSchema = z.object({
  keyName: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-Z_][A-Z0-9_]{1,63}$/, 'Secret key must match ^[A-Z_][A-Z0-9_]{1,63}$')),
  value: z.string().min(1, 'Secret value cannot be empty').max(65_536),
  scope: z.enum(['global', 'job']).default('global'),
  jobId: z.string().trim().max(128).nullable().optional(),
  description: z.string().trim().max(512).optional(),
});

export const webhookCreateSchema = z.object({
  name: z.string().trim().min(1, 'Webhook name is required').max(120),
  url: z.string().trim().url('Valid webhook URL is required').max(2048),
  events: z.array(z.string().trim().min(1).max(64)).min(1, 'At least one webhook event is required').max(16),
  signingSecret: z.string().trim().max(256).optional(),
});

export const apiKeyCreateSchema = z.object({
  name: z.string().trim().min(1, 'API key name is required').max(120),
  scopes: z
    .array(z.enum(ALL_PERMISSIONS))
    .min(1, 'At least one valid scope is required')
    .default(['jobs:read', 'jobs:run', 'runs:read']),
  rateLimitTier: z.enum(['standard', 'elevated', 'enterprise']).default('standard'),
});

// ==================== CONNECTORS, DAG & XCOM ====================
export const testConnectorSchema = z.object({
  runtime: z.enum(['native_files', 'native_sftp', 'native_email']),
  scriptBody: z.string().min(2).max(65_536),
  jobId: z.string().trim().max(128).optional(),
  allowedMountIds: z.array(z.string().trim().min(1)).max(32).optional(),
  secretKeys: z.array(z.string().trim().min(1)).max(64).optional(),
  envOverrides: envOverridesSchema.optional(),
});

export const dagDependencySchema = z.object({
  parentJobId: z.string().trim().min(1).max(128),
  childJobId: z.string().trim().min(1).max(128),
  condition: z.enum(['ON_SUCCESS', 'ON_FAILURE', 'ALWAYS']).optional(),
  joinMode: z.enum(['ALL_PARENTS', 'ANY_PARENT']).optional(),
});

export const xcomEntrySchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/, 'XCom key must match ^[A-Za-z_][A-Za-z0-9_.-]{0,63}$'),
  value: z.union([z.string(), z.number(), z.boolean(), z.record(z.string(), z.unknown()), z.array(z.unknown()), z.null()]),
});

// ==================== GOVERNANCE, SECURITY, FLEET & OBSERVABILITY ====================
export const retentionPolicySchema = z.object({
  enabled: z.boolean().optional(),
  runLogsDays: z.number().int().min(1).max(3650).optional(),
  jobRunsDays: z.number().int().min(1).max(3650).optional(),
  webhookDeliveriesDays: z.number().int().min(1).max(3650).optional(),
  sweepIntervalMinutes: z.number().int().min(5).max(1440).optional(),
});

export const securityEndpointsSchema = z.object({
  protectMetrics: z.boolean().optional(),
  protectApiDocs: z.boolean().optional(),
  allowLocalhostMetricsWithoutToken: z.boolean().optional(),
  rotateMetricsToken: z.boolean().optional(),
});

export const distributionConfigSchema = z.object({
  githubRepo: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/, 'GitHub repository must match owner/repo format')
    .default('salvo8519/cronforge'),
  releaseTag: z.string().trim().min(1).max(64).default(CRONFORGE_RELEASE_TAG),
  dockerImage: z.string().trim().min(1).max(256).optional(),
  defaultControlPlanePort: z.coerce.number().int().min(1024).max(65535).default(3000),
  defaultInstallMode: z.enum(['full', 'agent', 'control-plane']).default('full'),
});

export const oidcConfigSchema = z.object({
  enabled: z.boolean(),
  issuerUrl: z.string().trim().max(512).default(''),
  clientId: z.string().trim().max(256).default(''),
  jwksUri: z.string().trim().max(512).default(''),
  pkceEnforced: z.boolean().default(true),
  roleClaim: z.string().trim().min(1).max(64).default('groups'),
});

export const workerQueueConfigSchema = z.object({
  mode: z.enum(['local-node', 'rust-runner']).default('local-node'),
  agentTransport: z.enum(['auto', 'nats', 'https-sse']).default('auto'),
  natsEnabled: z.boolean().default(false),
  natsUrl: z.string().trim().max(512).default('nats://nats-jetstream.internal:4222'),
  streamName: z.string().trim().min(1).max(64).default('CRONFORGE_JOBS'),
  maxConcurrentJobs: z.coerce.number().int().min(1).max(64).default(8),
});

export const sandboxPolicySchema = z.object({
  defaultIsolation: z.enum(['local', 'docker']).default('local'),
  defaultImages: z
    .object({
      bash: z.string().trim().min(1).max(256).default(DEFAULT_SANDBOX_IMAGES.bash),
      python3: z.string().trim().min(1).max(256).default(DEFAULT_SANDBOX_IMAGES.python3),
      node: z.string().trim().min(1).max(256).default(DEFAULT_SANDBOX_IMAGES.node),
      powershell: z.string().trim().min(1).max(256).default(DEFAULT_SANDBOX_IMAGES.powershell),
    })
    .optional(),
  defaultMemoryMb: z.coerce.number().int().min(64).max(16384).default(256),
  defaultCpuLimit: z.coerce.number().min(0.1).max(16).default(0.5),
  defaultNetworkMode: z.enum(['none', 'bridge']).default('none'),
  allowFallbackToLocal: z.boolean().default(true),
});

export const allowedMountCreateSchema = z.object({
  name: z.string().trim().min(1, 'Mount name is required').max(120),
  hostPath: z.string().trim().min(1, 'Host path is required').max(512),
  containerPath: z.string().trim().min(1, 'Container path is required').max(512),
  accessMode: z.enum(['ro', 'rw']).default('ro'),
  description: z.string().trim().max(512).optional(),
});

export const allowedMountPatchSchema = z.object({
  enabled: z.boolean().optional(),
  accessMode: z.enum(['ro', 'rw']).optional(),
});

export const enrollmentTokenCreateSchema = z.object({
  name: z.string().trim().min(1, 'Agent enrollment name is required').max(120),
  tags: z.union([z.array(z.string().trim().min(1).max(48)), z.string()]).optional(),
  expiresHours: z.coerce.number().int().min(1).max(720).default(24),
});

export const agentConfigPatchSchema = z.object({
  maxConcurrentJobs: z.number().int().min(1).max(32).optional(),
  targetVersion: z.string().trim().max(32).nullable().optional(),
  clientCertFingerprint: z
    .string()
    .trim()
    .regex(/^([0-9a-fA-F]{64}|([0-9a-fA-F]{2}:){31}[0-9a-fA-F]{2})$/, 'Must be a valid SHA-256 certificate fingerprint')
    .nullable()
    .optional(),
});

export const releaseManifestSchema = z.object({
  version: z.string().trim().regex(/^v?\d+\.\d+\.\d+([.-][a-zA-Z0-9]+)?$/, 'Invalid semver version'),
  platform: z.enum(['windows', 'macos', 'linux', 'all']).default('all'),
  arch: z.enum(['x64', 'arm64', 'all']).default('all'),
  downloadUrl: z.string().trim().url().max(1024),
  sha256: z.string().trim().regex(/^[0-9a-fA-F]{64}$/, 'sha256 must be a 64-character hex digest'),
  notes: z.string().trim().max(1000).optional(),
  mandatory: z.boolean().optional(),
});

export const agentEnrollSchema = z.object({
  enrollmentToken: z.string().trim().min(8).max(256),
  name: z.string().trim().max(80).optional(),
  osPlatform: z.string().trim().max(32).optional(),
  arch: z.string().trim().max(32).optional(),
  runnerVersion: z.string().trim().max(32).optional(),
  maxConcurrentJobs: z.coerce.number().int().min(1).max(32).optional(),
  transportMode: z.enum(['nats', 'https-sse']).optional(),
  clientCertFingerprint: z.string().trim().max(128).optional(),
});

export const agentUpdateStatusSchema = z.object({
  updateStatus: z.string().trim().min(1).max(64),
  runnerVersion: z.string().trim().max(32).optional(),
});

export const agentMtlsPolicySchema = z.object({
  mode: z.enum(['off', 'optional', 'required']),
  trustedCaPem: z.string().max(65_536).optional(),
  allowedFingerprints: z
    .array(
      z
        .string()
        .trim()
        .regex(/^([0-9a-fA-F]{64}|([0-9a-fA-F]{2}:){31}[0-9a-fA-F]{2})$/, 'Invalid SHA-256 fingerprint')
    )
    .max(128)
    .optional(),
  trustProxyHeader: z.boolean().optional(),
  proxyCertHeader: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9-]{3,64}$/, 'Invalid HTTP header name')
    .optional(),
});

export const telemetryConfigSchema = z.object({
  enabled: z.boolean(),
  serviceName: z.string().trim().min(1).max(64).default('cronforge-control-plane'),
  otlpEndpoint: z.string().trim().max(512).default(''),
  sampleRate: z.coerce.number().min(0).max(1).default(1),
  propagateTraceContext: z.boolean().default(true),
  headers: z.record(z.string().max(64), z.string().max(512)).optional(),
});

export const migrationRollbackSchema = z.object({
  confirm: z.literal(true, { message: 'Explicit confirm: true is required to roll back a schema migration' }),
});

export const sseTicketSchema = z.object({
  scope: z.enum(['events', 'run_logs']).default('events'),
  runId: z.string().trim().max(128).optional(),
});

export const garageStorageConfigSchema = z.object({
  enabled: z.boolean(),
  endpoint: z.string().trim().max(512).default('http://127.0.0.1:3900'),
  region: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Invalid S3 region name')
    .default('garage'),
  bucket: z
    .string()
    .trim()
    .min(1)
    .max(63)
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'Invalid S3 bucket name')
    .default('cronforge-logs'),
  forcePathStyle: z.boolean().default(true),
  accessKeyId: z.string().trim().max(128).default(''),
  secretAccessKey: z.string().max(256).optional(),
  offloadLineThreshold: z.coerce.number().int().min(50).max(100_000).default(500),
  offloadByteThreshold: z.coerce.number().int().min(4096).max(50_000_000).default(65_536),
  prefix: z
    .string()
    .trim()
    .max(64)
    .regex(/^[a-zA-Z0-9/_-]*$/, 'Invalid object prefix')
    .default('runs'),
});

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(128).optional(),
  status: z.string().trim().max(32).optional(),
  runtime: z.string().trim().max(32).optional(),
  trigger: z.string().trim().max(32).optional(),
  tag: z.string().trim().max(64).optional(),
  jobId: z.string().trim().max(128).optional(),
  action: z.string().trim().max(80).optional(),
  actor: z.string().trim().max(128).optional(),
  resourceType: z.string().trim().max(64).optional(),
});

/**
 * Central Pydantic-equivalent registry of all domain validation schemas.
 */
export const DOMAIN_MODEL_SCHEMAS = {
  LoginRequest: loginSchema,
  DemoLoginRequest: demoLoginSchema,
  UserCreate: createUserSchema,
  UserUpdate: updateUserSchema,
  RoleCreate: createRoleSchema,
  RoleUpdate: updateRoleSchema,
  JobCreate: jobCreateSchema,
  JobUpdate: jobUpdateSchema,
  JobRollback: jobRollbackSchema,
  JobRunTrigger: jobRunTriggerSchema,
  JobAsyncDispatch: dispatchJobSchema,
  CronPreview: cronPreviewSchema,
  SchedulerState: schedulerStateSchema,
  DlqReplay: dlqReplaySchema,
  DlqBulkReplay: dlqBulkReplaySchema,
  SecretUpsert: secretUpsertSchema,
  WebhookCreate: webhookCreateSchema,
  ApiKeyCreate: apiKeyCreateSchema,
  ConnectorTest: testConnectorSchema,
  DagDependency: dagDependencySchema,
  WorkflowXcomEntry: xcomEntrySchema,
  RetentionPolicy: retentionPolicySchema,
  SecurityEndpoints: securityEndpointsSchema,
  DistributionConfig: distributionConfigSchema,
  OidcConfig: oidcConfigSchema,
  WorkerQueueConfig: workerQueueConfigSchema,
  SandboxPolicy: sandboxPolicySchema,
  AllowedMountCreate: allowedMountCreateSchema,
  AllowedMountPatch: allowedMountPatchSchema,
  EnrollmentTokenCreate: enrollmentTokenCreateSchema,
  AgentConfigPatch: agentConfigPatchSchema,
  AgentReleaseManifest: releaseManifestSchema,
  AgentEnroll: agentEnrollSchema,
  AgentUpdateStatus: agentUpdateStatusSchema,
  AgentMtlsPolicy: agentMtlsPolicySchema,
  TelemetryConfig: telemetryConfigSchema,
  MigrationRollback: migrationRollbackSchema,
  SseTicket: sseTicketSchema,
  GarageStorageConfig: garageStorageConfigSchema,
  PaginationQuery: paginationQuerySchema,
  ResultAck: resultAckSchema,
  RunArtifactUpload: artifactUploadSchema,
  StateTransitionRuleCreate: stateTransitionRuleCreateSchema,
} as const;

export function getRegisteredDomainModels(): string[] {
  return Object.keys(DOMAIN_MODEL_SCHEMAS);
}

export function validateWithZod<T>(
  schema: z.ZodType<T>,
  input: unknown
): { ok: true; data: T } | { ok: false; message: string; issues: Array<{ path: string; message: string }> } {
  const res = schema.safeParse(input);
  if (res.success) {
    return { ok: true, data: res.data };
  }
  const first = res.error.issues[0];
  const field = first?.path?.length ? `${first.path.join('.')}: ` : '';
  return {
    ok: false,
    message: `${field}${first?.message ?? 'Invalid request payload'}`,
    issues: res.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  };
}

/**
 * Reads a named route parameter (`/jobs/:jobId`) as a string.
 *
 * Express 5 types `req.params` values as `string | string[]` because wildcard segments can
 * capture several path parts. A named `:param` segment always yields one string; anything else
 * means the route and the handler disagree, which is a programming error and surfaces as a 500.
 */
export function routeParam(req: { params: Record<string, string | string[] | undefined> }, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Route parameter "${name}" is missing or not a single path segment`);
  }
  return value;
}
