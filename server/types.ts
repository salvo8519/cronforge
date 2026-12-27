export {
  ALL_PERMISSIONS,
  type AgentMtlsMode,
  type AgentMtlsPolicyConfig,
  type AgentSigningKeyInfo,
  type AgentTransportMode,
  type AgentTransportStrategy,
  type ApiResponseEnvelope,
  type BlackoutWindow,
  type ConcurrencyPolicy,
  type ContainerNetworkMode,
  type DagCondition,
  type DagJoinMode,
  type ExecutionMode,
  type GarageStorageConfig,
  type HolidayCalendarId,
  type IsolationMode,
  type JetStreamStatusReport,
  type JetStreamStreamInfo,
  type JobRuntime,
  type JobStatus,
  type MisfirePolicy,
  type PaginationMeta,
  type Permission,
  type ProcessRole,
  type RateLimitTier,
  type RetentionPolicyConfig,
  type RunStatus,
  type RunTrigger,
  type XcomValueType,
} from '../shared/types.js';

import type {
  AgentTransportMode,
  AgentTransportStrategy,
  BlackoutWindow,
  ConcurrencyPolicy,
  ContainerNetworkMode,
  DagCondition,
  DagJoinMode,
  ExecutionMode,
  HolidayCalendarId,
  IsolationMode,
  JobRuntime,
  JobStatus,
  MisfirePolicy,
  Permission,
  RunStatus,
  RunTrigger,
  XcomValueType,
} from '../shared/types.js';

export interface GarageStorageTestResult {
  ok: boolean;
  endpoint: string;
  bucket: string;
  region: string;
  latencyMs: number;
  objectKey: string | null;
  message: string;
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
  dialect: 'postgres';
  executionMs: number;
  appliedAt: string;
  reversible: boolean;
  checksumValid: boolean;
}

export interface MigrationStatusReport {
  activeDialect: 'postgres';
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
  dialect: 'postgres';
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
