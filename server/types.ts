export type JobRuntime =
  | 'bash'
  | 'python3'
  | 'node'
  | 'powershell'
  | 'http'
  | 'native_files'
  | 'native_sftp'
  | 'native_email';
export type JobStatus = 'ACTIVE' | 'PAUSED' | 'RUNNING' | 'FAILING';
export type ConcurrencyPolicy = 'FORBID_OVERLAP' | 'ALLOW' | 'REPLACE';
export type MisfirePolicy = 'SKIP' | 'RUN_ONCE' | 'CATCH_UP';
export type HolidayCalendarId = 'none' | 'IT' | 'US' | 'EU';

export interface BlackoutWindow {
  id: string;
  label: string;
  type: 'date' | 'date_range' | 'daily_window' | 'weekdays';
  date?: string;
  startDate?: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  weekdays?: number[];
}
export type RunTrigger = 'CRON' | 'MANUAL' | 'API' | 'RETRY' | 'REPLAY' | 'DAG';
export type RunStatus = 'QUEUED' | 'RUNNING' | 'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'KILLED';
export type RateLimitTier = 'standard' | 'elevated' | 'enterprise';
export type IsolationMode = 'local' | 'docker';
export type ContainerNetworkMode = 'none' | 'bridge';
export type ExecutionMode = 'local-sandbox' | 'docker-ephemeral' | 'remote-agent' | 'native-connector';
export type AgentTransportStrategy = 'auto' | 'nats' | 'https-sse';
export type AgentTransportMode = 'nats' | 'https-sse';
export type DagCondition = 'ON_SUCCESS' | 'ON_FAILURE' | 'ALWAYS';
export type DagJoinMode = 'ALL_PARENTS' | 'ANY_PARENT';
export type ProcessRole = 'all' | 'api' | 'scheduler' | 'worker';

export interface GarageStorageConfig {
  enabled: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  accessKeyId: string;
  hasSecretKey: boolean;
  offloadLineThreshold: number;
  offloadByteThreshold: number;
  prefix: string;
}

export interface GarageStorageTestResult {
  ok: boolean;
  endpoint: string;
  bucket: string;
  region: string;
  latencyMs: number;
  objectKey: string | null;
  message: string;
}

export interface JetStreamStreamInfo {
  name: string;
  subjects: string[];
  messages: number;
  bytes: number;
  consumers: number;
}

export interface JetStreamStatusReport {
  connected: boolean;
  role: ProcessRole;
  natsUrl: string;
  eventsFanoutActive: boolean;
  publishedDispatchCount: number;
  publishedEventCount: number;
  publishedLogBatchCount: number;
  streams: JetStreamStreamInfo[];
  error: string | null;
}

export interface AuditMerkleBatchRecord {
  id: string;
  firstAuditId: number;
  lastAuditId: number;
  leafCount: number;
  merkleRoot: string;
  prevBatchHash: string;
  createdAt: string;
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface DistributionConfig {
  githubRepo: string;
  releaseTag: string;
  dockerImage: string;
  defaultControlPlanePort: number;
  defaultInstallMode: 'full' | 'agent' | 'control-plane';
}

export interface RetentionPolicyConfig {
  enabled: boolean;
  runLogsDays: number;
  jobRunsDays: number;
  webhookDeliveriesDays: number;
  sweepIntervalMinutes: number;
}

export interface SecurityEndpointsConfig {
  protectMetrics: boolean;
  protectApiDocs: boolean;
  allowLocalhostMetricsWithoutToken: boolean;
  metricsTokenHash?: string | null;
  metricsTokenPrefix?: string | null;
}

export interface JobDependencyRecord {
  id: string;
  parentJobId: string;
  childJobId: string;
  condition: DagCondition;
  joinMode: DagJoinMode;
  createdAt: string;
}

export interface AgentReleaseManifestRecord {
  id: string;
  version: string;
  platform: 'windows' | 'macos' | 'linux' | 'all';
  arch: 'x64' | 'arm64' | 'all';
  downloadUrl: string;
  sha256: string;
  signatureHex: string;
  ed25519Signature: string | null;
  publicKeyId: string | null;
  notes: string;
  mandatory: boolean;
  createdBy: string;
  createdAt: string;
}

export interface AgentSigningKeyInfo {
  publicKeyId: string;
  publicKeyPem: string;
  algorithm: 'Ed25519';
  source: 'env' | 'kms-vault';
  createdAt: string;
}

export type AgentMtlsMode = 'off' | 'optional' | 'required';

export interface AgentMtlsPolicyConfig {
  mode: AgentMtlsMode;
  trustedCaPem: string;
  allowedFingerprints: string[];
  trustProxyHeader: boolean;
  proxyCertHeader: string;
}

export interface TelemetryConfig {
  enabled: boolean;
  serviceName: string;
  otlpEndpoint: string;
  sampleRate: number;
  propagateTraceContext: boolean;
  headers: Record<string, string>;
}

export interface TraceSpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: 'SERVER' | 'INTERNAL' | 'CLIENT';
  status: 'OK' | 'ERROR';
  startedAt: string;
  durationMs: number;
  attributes: Record<string, string | number | boolean>;
}

export type XcomValueType = 'string' | 'number' | 'boolean' | 'json';

export interface WorkflowXcomRecord {
  id: string;
  workflowRunId: string;
  runId: string;
  jobId: string;
  jobName?: string;
  jobSlug?: string;
  key: string;
  valueType: XcomValueType;
  value: unknown;
  redacted: boolean;
  createdAt: string;
}

export interface AppliedMigrationRecord {
  version: number;
  name: string;
  checksumSha256: string;
  dialect: 'sqlite' | 'postgres';
  executionMs: number;
  appliedAt: string;
  reversible: boolean;
  checksumValid: boolean;
}

export interface MigrationStatusReport {
  activeDialect: 'sqlite' | 'postgres';
  currentVersion: number;
  latestVersion: number;
  pendingCount: number;
  integrityOk: boolean;
  applied: AppliedMigrationRecord[];
  pending: Array<{ version: number; name: string; checksumSha256: string; reversible: boolean }>;
}

export interface ClusterLeaseStatus {
  leaseName: string;
  nodeId: string;
  holderId: string | null;
  isLeader: boolean;
  acquiredAt: string | null;
  expiresAt: string | null;
  dialect: 'sqlite' | 'postgres';
}

/**
 * Default container images per script runtime for Docker isolation. Single source for the seeded
 * sandbox policy, the policy defaults and the executor fallback.
 */
export const DEFAULT_SANDBOX_IMAGES = {
  bash: 'alpine:3.20',
  python3: 'python:3.12-slim',
  node: 'node:26-slim',
  powershell: 'mcr.microsoft.com/powershell:lts-alpine-3.20',
} as const;

export const ALL_PERMISSIONS = [
  'jobs:read',
  'jobs:write',
  'jobs:run',
  'jobs:delete',
  'runs:read',
  'runs:kill',
  'dlq:read',
  'dlq:replay',
  'secrets:read',
  'secrets:write',
  'webhooks:read',
  'webhooks:write',
  'apikeys:read',
  'apikeys:write',
  'users:read',
  'users:write',
  'security:read',
  'security:write',
  'audit:read',
] as const;

export type Permission = (typeof ALL_PERMISSIONS)[number];

export interface RoleRecord {
  id: string;
  name: string;
  description: string;
  permissions: Permission[];
  system: boolean;
}

export interface UserRecord {
  id: string;
  email: string;
  fullName: string;
  roleId: string;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AllowedMountRecord {
  id: string;
  name: string;
  hostPath: string;
  containerPath: string;
  accessMode: 'ro' | 'rw';
  description: string;
  enabled: boolean;
  createdBy: string;
  createdAt: string;
}

export interface SandboxPolicyConfig {
  defaultIsolation: IsolationMode;
  defaultImages: {
    bash: string;
    python3: string;
    node: string;
    powershell: string;
  };
  defaultMemoryMb: number;
  defaultCpuLimit: number;
  defaultNetworkMode: ContainerNetworkMode;
  allowFallbackToLocal: boolean;
}

export interface WorkerQueueConfig {
  mode: 'local-node' | 'rust-runner';
  agentTransport: AgentTransportStrategy;
  natsEnabled: boolean;
  natsUrl: string;
  streamName: string;
  maxConcurrentJobs: number;
}

export interface RemoteAgentRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  tags: string[];
  osPlatform: string;
  arch: string;
  runnerVersion: string;
  transportMode: AgentTransportMode;
  status: 'ONLINE' | 'OFFLINE';
  maxConcurrentJobs: number;
  targetVersion: string | null;
  updateStatus: string;
  clientCertFingerprint: string | null;
  mtlsVerified: boolean;
  lastHeartbeatAt: string | null;
  createdAt: string;
}

export interface AgentEnrollmentTokenRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  tags: string[];
  expiresAt: string;
  usedAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface JobRecord {
  id: string;
  name: string;
  slug: string;
  description: string;
  tags: string[];
  runtime: JobRuntime;
  status: JobStatus;
  cronExpression: string;
  timezone: string;
  workingDir: string | null;
  timeoutSeconds: number;
  maxRetries: number;
  retryBackoffSec: number;
  concurrencyPolicy: ConcurrencyPolicy;
  misfirePolicy: MisfirePolicy;
  misfireGraceSec: number;
  holidayCalendar: HolidayCalendarId;
  blackoutWindows: BlackoutWindow[];
  expectedExitCode: number;
  secretKeys: string[];
  isolationMode: IsolationMode;
  containerImage: string | null;
  memoryLimitMb: number;
  cpuLimit: number;
  networkMode: ContainerNetworkMode;
  allowedMountIds: string[];
  targetAgentTag: string | null;
  currentVersion: number;
  scriptBody: string;
  httpUrl?: string | null;
  httpMethod?: string | null;
  httpHeaders?: Record<string, string>;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: RunStatus | null;
  avgDurationMs: number;
  createdAt: string;
  updatedAt: string;
}

export interface JobVersionRecord {
  id: string;
  jobId: string;
  version: number;
  scriptBody: string;
  scriptSha256: string;
  changeNote: string;
  createdBy: string;
  createdAt: string;
}

export interface JobRunRecord {
  id: string;
  jobId: string;
  jobName?: string;
  jobRuntime?: JobRuntime;
  version: number;
  trigger: RunTrigger;
  status: RunStatus;
  dryRun: boolean;
  exitCode: number | null;
  durationMs: number | null;
  worker: string;
  executionMode: ExecutionMode;
  fallbackReason: string | null;
  agentId: string | null;
  pid: number | null;
  attempt: number;
  maxAttempts: number;
  errorMessage: string | null;
  envOverrides: Record<string, string>;
  workflowRunId?: string | null;
  correlationId?: string | null;
  callbackUrl?: string | null;
  traceId?: string | null;
  spanId?: string | null;
  logStorageBackend?: 'db' | 'garage';
  logObjectKey?: string | null;
  logCompressedBytes?: number | null;
  logLineCount?: number | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface RunLogEntry {
  id: number;
  runId: string;
  ts: string;
  stream: 'stdout' | 'stderr' | 'system';
  line: string;
}

export interface DlqEntry {
  id: string;
  runId: string;
  jobId: string;
  jobName: string;
  exitCode: number | null;
  errorCode: string;
  errorSummary: string;
  envOverrides: Record<string, string>;
  replayed: boolean;
  replayedRunId: string | null;
  createdAt: string;
}

export interface SecretMetaRecord {
  id: string;
  keyName: string;
  scope: 'global' | 'job';
  jobId: string | null;
  description: string;
  kmsKeyVersion: number;
  maskedValue: string;
  createdBy: string;
  updatedAt: string;
}

export interface WebhookRecord {
  id: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  kmsKeyVersion: number;
  maskedSecret: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryRecord {
  id: string;
  webhookId: string;
  event: string;
  statusCode: number | null;
  success: boolean;
  responsePreview: string;
  signatureHeader: string;
  durationMs: number;
  attemptCount?: number;
  maxAttempts?: number;
  nextRetryAt?: string | null;
  createdAt: string;
}

export interface AuditLogRecord {
  id: number;
  ts: string;
  actorId: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  details: Record<string, unknown>;
  ipAddress: string;
  prevHash: string;
  recordHash: string;
}

export interface ApiResponseEnvelope<T = unknown> {
  api_version: 'v1';
  request_id: string;
  timestamp: string;
  success: boolean;
  data: T | null;
  meta?: Record<string, unknown>;
  error: {
    code: string;
    message: string;
    details?: unknown;
  } | null;
}
