/**
 * Canonical CronForge domain types shared between the Control Plane server and React UI.
 * Keeping these contracts in shared/ avoids drift between server/types.ts and src/types.ts.
 */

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
export type AgentMtlsMode = 'off' | 'optional' | 'required';
export type XcomValueType = 'string' | 'number' | 'boolean' | 'json';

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

export interface AgentSigningKeyInfo {
  publicKeyId: string;
  publicKeyPem: string;
  algorithm: 'Ed25519';
  source: 'env' | 'kms-vault';
  createdAt: string;
}

export interface AgentMtlsPolicyConfig {
  mode: AgentMtlsMode;
  trustedCaPem: string;
  allowedFingerprints: string[];
  trustProxyHeader: boolean;
  proxyCertHeader: string;
}

export interface RetentionPolicyConfig {
  enabled: boolean;
  runLogsDays: number;
  jobRunsDays: number;
  webhookDeliveriesDays: number;
  sweepIntervalMinutes: number;
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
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
