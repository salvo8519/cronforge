import {
  connect,
  type JetStreamClient,
  type JetStreamManager,
  type NatsConnection,
  RetentionPolicy,
  StorageType,
  StringCodec,
  type Subscription,
} from 'nats';
import type { ControlPlaneDb } from './db.js';
import { eventBus, type RunStatusEvent } from './eventBus.js';
import { logger } from './logger.js';
import type { JetStreamStatusReport, JetStreamStreamInfo, ProcessRole, WorkerQueueConfig } from './types.js';

const sc = StringCodec();

export const JETSTREAM_STREAMS = {
  DISPATCH: {
    name: 'CRONFORGE_DISPATCH',
    subjects: ['cronforge.dispatch.>'],
    retention: RetentionPolicy.Workqueue,
  },
  EVENTS: {
    name: 'CRONFORGE_EVENTS',
    subjects: ['cronforge.events.>'],
    retention: RetentionPolicy.Limits,
  },
  LOGS: {
    name: 'CRONFORGE_LOGS',
    subjects: ['cronforge.logs.>'],
    retention: RetentionPolicy.Limits,
  },
} as const;

export function resolveProcessRole(override?: string): ProcessRole {
  const raw = (override ?? process.env.CRONFORGE_ROLE ?? 'all').trim().toLowerCase();
  if (raw === 'api' || raw === 'scheduler' || raw === 'worker') return raw;
  return 'all';
}

/**
 * Distributed NATS JetStream mesh coordinator for CronForge high-scale deployments.
 * Provisions durable streams (DISPATCH work-queue, EVENTS fan-out, LOGS ingestion),
 * bridges RunStatus events across horizontally scaled API/Scheduler/Worker pods,
 * and degrades gracefully to local in-process eventBus + PostgreSQL queue when NATS is offline.
 */
export class JetStreamMeshService {
  private nc: NatsConnection | null = null;
  private js: JetStreamClient | null = null;
  private jsm: JetStreamManager | null = null;
  private eventsSub: Subscription | null = null;
  private lastError: string | null = null;
  private publishedDispatchCount = 0;
  private publishedEventCount = 0;
  private publishedLogBatchCount = 0;
  private offLocalStatus: (() => void) | null = null;
  private readonly nodeId: string;

  constructor(
    private readonly store: ControlPlaneDb,
    public readonly role: ProcessRole = resolveProcessRole(),
    nodeId?: string
  ) {
    this.nodeId = nodeId ?? `cf-${role}-${process.pid}`;
  }

  public async getNatsUrl(): Promise<string> {
    const cfg = await this.store.getSetting<Partial<WorkerQueueConfig>>('worker_queue', {});
    return (process.env.NATS_URL || cfg.natsUrl || 'nats://127.0.0.1:4222').trim();
  }

  public async isNatsEnabled(): Promise<boolean> {
    if (process.env.NATS_URL?.trim()) return true;
    const cfg = await this.store.getSetting<Partial<WorkerQueueConfig>>('worker_queue', {});
    return Boolean(cfg.natsEnabled);
  }

  public isConnected(): boolean {
    return Boolean(this.nc && !this.nc.isClosed());
  }

  public async connectIfEnabled(forceUrl?: string): Promise<boolean> {
    if (!forceUrl && !(await this.isNatsEnabled())) return false;
    if (this.nc && !this.nc.isClosed()) return true;

    const url = (forceUrl ?? (await this.getNatsUrl())).trim();
    if (!url) return false;

    try {
      const nc = await connect({
        servers: url,
        name: this.nodeId,
        timeout: 1500,
        maxReconnectAttempts: 2,
      });
      this.nc = nc;
      this.js = nc.jetstream();
      this.jsm = await nc.jetstreamManager();
      this.lastError = null;

      await this.ensureStreams();
      this.startEventFanoutBridge();

      void nc.closed().then(() => {
        if (this.nc === nc) {
          this.nc = null;
          this.js = null;
          this.jsm = null;
          this.eventsSub = null;
        }
      });
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Unable to connect to NATS JetStream';
      this.nc = null;
      this.js = null;
      this.jsm = null;
      return false;
    }
  }

  public async ensureStreams(): Promise<JetStreamStreamInfo[]> {
    if (!this.jsm) return [];
    const results: JetStreamStreamInfo[] = [];

    for (const spec of Object.values(JETSTREAM_STREAMS)) {
      try {
        const info = await this.jsm.streams.info(spec.name);
        results.push({
          name: info.config.name,
          subjects: info.config.subjects ?? [...spec.subjects],
          messages: info.state.messages,
          bytes: info.state.bytes,
          consumers: info.state.consumer_count,
        });
      } catch {
        const created = await this.jsm.streams.add({
          name: spec.name,
          subjects: [...spec.subjects],
          retention: spec.retention,
          storage: StorageType.File,
          max_age: 24 * 60 * 60 * 1_000_000_000, // 24h in ns
          max_msgs: 250_000,
        });
        results.push({
          name: created.config.name,
          subjects: created.config.subjects ?? [...spec.subjects],
          messages: created.state.messages,
          bytes: created.state.bytes,
          consumers: created.state.consumer_count,
        });
      }
    }

    return results;
  }

  /**
   * Bridges local eventBus run status updates onto NATS (`cronforge.events.run_status`)
   * so horizontally scaled API pods deliver real-time SSE updates regardless of which
   * scheduler/worker pod executed the job.
   */
  private startEventFanoutBridge(): void {
    if (!this.nc || this.eventsSub) return;

    this.eventsSub = this.nc.subscribe('cronforge.events.run_status');
    void (async () => {
      if (!this.eventsSub) return;
      for await (const msg of this.eventsSub) {
        try {
          const parsed = JSON.parse(sc.decode(msg.data)) as { originNodeId: string; event: RunStatusEvent };
          if (parsed.originNodeId === this.nodeId) continue;
          eventBus.emitRunStatus(parsed.event);
        } catch (err) {
          logger.debug({ err }, 'Ignored malformed NATS run_status event payload');
        }
      }
    })();

    if (!this.offLocalStatus) {
      this.offLocalStatus = eventBus.onAnyStatus((ev) => {
        if (!this.nc || this.nc.isClosed()) return;
        try {
          this.nc.publish(
            'cronforge.events.run_status',
            sc.encode(JSON.stringify({ originNodeId: this.nodeId, event: ev }))
          );
          this.publishedEventCount += 1;
        } catch (err) {
          logger.debug({ err }, 'Transient NATS run_status publish error');
        }
      });
    }
  }

  public async publishDispatch(targetTag: string, payload: Record<string, unknown>): Promise<boolean> {
    if (!this.js || !this.nc || this.nc.isClosed()) return false;
    const cleanTag = targetTag.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_') || 'default';
    try {
      await this.js.publish(`cronforge.dispatch.${cleanTag}`, sc.encode(JSON.stringify(payload)));
      this.publishedDispatchCount += 1;
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'JetStream dispatch publish failed';
      return false;
    }
  }

  public async publishLogBatch(runId: string, lineCount: number): Promise<boolean> {
    if (!this.js || !this.nc || this.nc.isClosed()) return false;
    try {
      await this.js.publish(
        `cronforge.logs.${runId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
        sc.encode(JSON.stringify({ runId, lineCount, ts: new Date().toISOString() }))
      );
      this.publishedLogBatchCount += 1;
      return true;
    } catch (err) {
      logger.debug({ err, runId }, 'Failed to publish JetStream log batch notification');
      return false;
    }
  }

  public async publishStateEvent(eventType: string, payload: Record<string, unknown>): Promise<boolean> {
    if (!this.js || !this.nc || this.nc.isClosed()) return false;
    const cleanSubject = eventType.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_') || 'unknown';
    try {
      await this.js.publish(`cronforge.events.${cleanSubject}`, sc.encode(JSON.stringify(payload)));
      this.publishedEventCount += 1;
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'JetStream state event publish failed';
      return false;
    }
  }

  public async getStatus(): Promise<JetStreamStatusReport> {
    const connected = Boolean(this.nc && !this.nc.isClosed());
    let streams: JetStreamStreamInfo[] = [];
    if (connected && this.jsm) {
      try {
        streams = await this.ensureStreams();
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : 'Failed to inspect JetStream streams';
      }
    } else {
      streams = Object.values(JETSTREAM_STREAMS).map((s) => ({
        name: s.name,
        subjects: [...s.subjects],
        messages: 0,
        bytes: 0,
        consumers: 0,
      }));
    }

    return {
      connected,
      role: this.role,
      natsUrl: await this.getNatsUrl(),
      eventsFanoutActive: Boolean(this.eventsSub),
      publishedDispatchCount: this.publishedDispatchCount,
      publishedEventCount: this.publishedEventCount,
      publishedLogBatchCount: this.publishedLogBatchCount,
      streams,
      error: this.lastError,
    };
  }

  public async close(): Promise<void> {
    this.offLocalStatus?.();
    this.offLocalStatus = null;
    if (this.eventsSub) {
      try {
        this.eventsSub.unsubscribe();
      } catch (err) {
        logger.debug({ err }, 'Error unsubscribing from NATS events subscription');
      }
      this.eventsSub = null;
    }
    if (this.nc) {
      try {
        await this.nc.close();
      } catch (err) {
        logger.debug({ err }, 'Error closing NATS connection');
      }
      this.nc = null;
      this.js = null;
      this.jsm = null;
    }
  }
}
