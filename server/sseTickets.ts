import crypto from 'node:crypto';
import type { Permission } from './types.js';

export interface SseTicketPayload {
  userId: string;
  email: string;
  roleId: string;
  permissions: Permission[];
  scope: 'events' | 'run_logs';
  runId?: string;
}

interface StoredTicket {
  payload: SseTicketPayload;
  expiresAtMs: number;
}

const DEFAULT_TICKET_TTL_MS = 30_000;
const MAX_TICKETS = 5_000;

/**
 * Short-lived, single-use SSE handshake ticket store (30s TTL).
 * Eliminates passing long-lived session tokens in EventSource query strings
 * where they could be recorded by reverse-proxy or CDN access logs.
 */
export class SseTicketStore {
  private tickets = new Map<string, StoredTicket>();

  public issue(payload: SseTicketPayload, ttlMs = DEFAULT_TICKET_TTL_MS): { ticket: string; expiresAt: string } {
    const now = Date.now();
    this.sweep(now);

    if (this.tickets.size >= MAX_TICKETS) {
      const oldestKey = this.tickets.keys().next().value;
      if (oldestKey) this.tickets.delete(oldestKey);
    }

    const ticket = `cf_sse_${crypto.randomBytes(24).toString('base64url')}`;
    const expiresAtMs = now + Math.max(5_000, Math.min(120_000, ttlMs));
    this.tickets.set(ticket, { payload, expiresAtMs });
    return { ticket, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  public consume(ticket: string, expectedScope: 'events' | 'run_logs', runId?: string): SseTicketPayload | null {
    const entry = this.tickets.get(ticket);
    if (!entry) return null;
    // Single-use: always delete immediately on first lookup
    this.tickets.delete(ticket);

    if (Date.now() > entry.expiresAtMs) return null;
    if (entry.payload.scope !== expectedScope) return null;
    if (expectedScope === 'run_logs' && entry.payload.runId && runId && entry.payload.runId !== runId) {
      return null;
    }
    return entry.payload;
  }

  private sweep(now: number): void {
    for (const [k, v] of this.tickets.entries()) {
      if (now > v.expiresAtMs) {
        this.tickets.delete(k);
      }
    }
  }
}
