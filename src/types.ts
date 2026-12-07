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
export type DagCondition = 'ON_SUCCESS' | 'ON_FAILURE' | 'ALWAYS';
export type DagJoinMode = 'ALL_PARENTS' | 'ANY_PARENT';
export type RunStatus = 'QUEUED' | 'RUNNING' | 'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'KILLED';
export type RateLimitTier = 'standard' | 'elevated' | 'enterprise';
export type IsolationMode = 'local' | 'docker';
export type ContainerNetworkMode = 'none' | 'bridge';
export type ExecutionMode = 'local-sandbox' | 'docker-ephemeral' | 'remote-agent' | 'native-connector';
export type AgentTransportStrategy = 'auto' | 'nats' | 'https-sse';
export type AgentTransportMode = 'nats' | 'https-sse';

export interface DistributionConfig {
  githubRepo: string;
  releaseTag: string;
  dockerImage: string;
  defaultControlPlanePort: number;
  defaultInstallMode: 'full' | 'agent' | 'control-plane';
}

export type SecuritySectionId =
  | 'sandbox'
  | 'workers'
  | 'cluster'
  | 'distribution'
  | 'oidc'
  | 'kms'
  | 'backups';

export type NavPageId =
  | 'dashboard'
  | 'jobs'
  | 'scheduler'
  | 'runs'
  | 'dlq'
  | 'secrets'
  | 'webhooks'
  | 'api-keys'
  | 'users-rbac'
  | 'roles-matrix'
  | 'audit'
  | 'security-sandbox'
  | 'security-agents'
  | 'security-cluster'
  | 'security-releases'
  | 'security-sso'
  | 'security-kms'
  | 'security-backups';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  roleId: string;
  roleName: string;
  permissions: string[];
}

export interface AllowedMountItem {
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

export interface SandboxPolicy {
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

export interface ContainerRuntimeStatus {
  available: boolean;
  engine: 'docker' | 'podman' | null;
  version: string | null;
  reason: string | null;
}

export interface RemoteAgentItem {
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
  clientCertFingerprint?: string | null;
  mtlsVerified?: boolean;
  lastHeartbeatAt: string | null;
  createdAt: string;
}

export interface EnrollmentTokenItem {
  id: string;
  name: string;
  tokenPrefix: string;
  tags: string[];
  expiresAt: string;
  usedAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface AgentTransportStatus {
  configuredStrategy: AgentTransportStrategy;
  effectiveChannel: AgentTransportMode;
  natsConnected: boolean;
  natsUrl: string;
  streamName: string;
  natsError: string | null;
  sseSubscribersCount: number;
}

export interface JobItem {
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

export interface JobVersionItem {
  id: string;
  jobId: string;
  version: number;
  scriptBody: string;
  scriptSha256: string;
  changeNote: string;
  createdBy: string;
  createdAt: string;
}

export interface RunItem {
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

export interface LogLine {
  id: number;
  runId: string;
  ts: string;
  stream: 'stdout' | 'stderr' | 'system';
  line: string;
}

export interface DlqItem {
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

export interface SecretItem {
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

export interface WebhookItem {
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

export interface WebhookDeliveryItem {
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

export interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  rateLimitTier: RateLimitTier;
  createdBy: string;
  revoked: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface UserItem {
  id: string;
  email: string;
  fullName: string;
  roleId: string;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface RoleItem {
  id: string;
  name: string;
  description: string;
  permissions: string[];
  system: boolean;
  userCount?: number;
}

export interface AuditItem {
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

export interface BackupItem {
  id: string;
  label: string;
  checksumSha256: string;
  kmsKeyVersion: number;
  sizeBytes: number;
  createdBy: string;
  createdAt: string;
}

export interface ConnectorTestResult {
  ok: boolean;
  runtime: 'native_files' | 'native_sftp' | 'native_email';
  latencyMs: number;
  summary: string;
  details: Record<string, unknown>;
}

export interface DagGraphNode {
  id: string;
  name: string;
  slug: string;
  runtime: JobRuntime;
  status: JobStatus;
  lastRunStatus: RunStatus | null;
  cronExpression: string;
  level: number;
}

export interface JobDependencyItem {
  id: string;
  parentJobId: string;
  childJobId: string;
  condition: DagCondition;
  joinMode: DagJoinMode;
  createdAt: string;
}

export interface DagGraphSnapshot {
  nodes: DagGraphNode[];
  edges: JobDependencyItem[];
  recentWorkflows: Array<{
    workflowRunId: string;
    startedAt: string;
    totalRuns: number;
    succeeded: number;
    failed: number;
    running: number;
  }>;
}

export interface RetentionPolicy {
  enabled: boolean;
  runLogsDays: number;
  jobRunsDays: number;
  webhookDeliveriesDays: number;
  sweepIntervalMinutes: number;
}

export interface RetentionPruneReport {
  ranAt: string;
  prunedSessions: number;
  prunedRunLogs: number;
  prunedJobRuns: number;
  prunedWebhookDeliveries: number;
  prunedEnrollmentTokens: number;
  totalPruned: number;
}

export interface ClusterHaStatus {
  activeDialect: 'sqlite' | 'postgres';
  postgres: {
    configured: boolean;
    connected: boolean;
    serverVersion: string | null;
    error: string | null;
  };
  leaderElection: {
    leaseName: string;
    nodeId: string;
    isLeader: boolean;
    holderId: string | null;
    acquiredAt: string | null;
    expiresAt: string | null;
    dialect: 'sqlite' | 'postgres';
  };
  activeLocalLocks: number;
}

export interface SecurityEndpointsStatus {
  protectMetrics: boolean;
  protectApiDocs: boolean;
  allowLocalhostMetricsWithoutToken: boolean;
  metricsTokenConfigured: boolean;
  metricsTokenPrefix: string | null;
  rawMetricsTokenOnce?: string | null;
}

export interface AgentReleaseManifestItem {
  id: string;
  version: string;
  platform: 'windows' | 'macos' | 'linux' | 'all';
  arch: 'x64' | 'arm64' | 'all';
  downloadUrl: string;
  sha256: string;
  signatureHex: string;
  ed25519Signature?: string | null;
  publicKeyId?: string | null;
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
  headers?: Record<string, string>;
}

export interface TraceSpanItem {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: 'SERVER' | 'CLIENT' | 'INTERNAL';
  startedAt: string;
  durationMs: number;
  status: 'OK' | 'ERROR';
  attributes: Record<string, string | number | boolean>;
}

export interface WorkflowXcomItem {
  id: string;
  workflowRunId: string;
  runId: string;
  jobId: string;
  jobName?: string;
  key: string;
  valueType: 'string' | 'number' | 'boolean' | 'json';
  value: unknown;
  redacted: boolean;
  createdAt: string;
}

export interface AppliedMigrationItem {
  version: number;
  name: string;
  dialect: 'sqlite' | 'postgres';
  checksumSha256: string;
  appliedAt: string;
  executionMs: number;
}

export interface MigrationStatusReport {
  dialect: 'sqlite' | 'postgres';
  currentVersion: number;
  latestVersion: number;
  pendingCount: number;
  integrityOk: boolean;
  driftDetails: string[];
  applied: AppliedMigrationItem[];
  pending: Array<{ version: number; name: string; description: string }>;
}

export type ProcessRole = 'all' | 'api' | 'scheduler' | 'worker';

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface GarageStorageConfig {
  enabled: boolean;
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  hasSecretKey: boolean;
  forcePathStyle: boolean;
  offloadLineThreshold: number;
  offloadByteThreshold: number;
  prefix: string;
}

export interface GarageStorageTestResult {
  ok: boolean;
  latencyMs: number;
  endpoint: string;
  bucket: string;
  region: string;
  message: string;
}

export interface GarageStorageStatusResponse {
  config: GarageStorageConfig;
  ready: boolean;
  metrics: {
    offloadedRunCount: number;
    offloadedBytesTotal: number;
  };
  logBatcher: {
    pendingBufferLines: number;
    totalFlushedLines: number;
    totalFlushedBatches: number;
    droppedOverflowLines: number;
  };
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
  natsUrl: string;
  role: ProcessRole;
  eventsFanoutActive: boolean;
  publishedDispatchCount: number;
  publishedEventCount: number;
  publishedLogBatchCount: number;
  streams: JetStreamStreamInfo[];
  error: string | null;
}

export interface AuditMerkleBatchItem {
  id: string;
  firstAuditId: number;
  lastAuditId: number;
  leafCount: number;
  merkleRoot: string;
  prevBatchHash: string;
  createdAt: string;
}

export interface AuditMerkleIntegrityReport {
  ok: boolean;
  totalAuditRows: number;
  totalMerkleBatches: number;
  sealedRecords: number;
  unsealedCount: number;
  latestRoot: string;
  chainValid: boolean;
  merkleValid: boolean;
  brokenAuditId: number | null;
  brokenBatchId: string | null;
}



