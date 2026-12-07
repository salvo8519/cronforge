import { EventEmitter } from 'node:events';
import type { RunLogEntry, RunStatus } from './types.js';

export interface RunStatusEvent {
  runId: string;
  jobId: string;
  status: RunStatus;
  exitCode: number | null;
  durationMs: number | null;
  finishedAt: string | null;
}

class ControlPlaneEventBus extends EventEmitter {
  emitRunLog(entry: RunLogEntry): void {
    this.emit(`run:log:${entry.runId}`, entry);
    this.emit('run:log', entry);
  }

  emitRunStatus(event: RunStatusEvent): void {
    this.emit(`run:status:${event.runId}`, event);
    this.emit('run:status', event);
  }

  onRunLog(runId: string, listener: (entry: RunLogEntry) => void): () => void {
    const channel = `run:log:${runId}`;
    this.on(channel, listener);
    return () => this.off(channel, listener);
  }

  onRunStatus(runId: string, listener: (event: RunStatusEvent) => void): () => void {
    const channel = `run:status:${runId}`;
    this.on(channel, listener);
    return () => this.off(channel, listener);
  }

  onAnyStatus(listener: (event: RunStatusEvent) => void): () => void {
    this.on('run:status', listener);
    return () => this.off('run:status', listener);
  }
}

export const eventBus = new ControlPlaneEventBus();
eventBus.setMaxListeners(200);
