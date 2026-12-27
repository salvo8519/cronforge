import crypto from 'node:crypto';
import { sha256Hex } from './crypto.js';
import type { ControlPlaneDb } from './db.js';
import type { Permission } from './types.js';

export interface SseTicketPayload {
  userId: string;
  email: string;
  roleId: string;
  permissions: Permission[];
  scope: 'events' | 'run_logs';
  runId?: string;
}

const DEFAULT_TICKET_TTL_MS = 30_000;

/**
 * Short-lived, single-use SSE handshake ticket store (30s TTL) backed by PostgreSQL 18 `sse_tickets`.
 * Works transparently across horizontally scaled multi-replica API pods (no in-memory sticky session needed)
 * and only stores SHA-256 hashes of tickets at rest.
 */
export class SseTicketStore {
  constructor(private readonly store: ControlPlaneDb) {}

  public async issue(
    payload: SseTicketPayload,
    ttlMs = DEFAULT_TICKET_TTL_MS
  ): Promise<{ ticket: string; expiresAt: string }> {
    const now = new Date();
    const clampedTtl = Math.max(5_000, Math.min(120_000, ttlMs));
    const expiresAt = new Date(now.getTime() + clampedTtl);
    const ticket = `cf_sse_${crypto.randomBytes(24).toString('base64url')}`;

    await this.store.repos.identity.createSseTicket({
      ticketHash: sha256Hex(ticket),
      userId: payload.userId,
      scope: payload.scope,
      runId: payload.runId,
      createdAt: now,
      expiresAt,
    });

    return { ticket, expiresAt: expiresAt.toISOString() };
  }

  public async consume(
    ticket: string,
    expectedScope: 'events' | 'run_logs',
    runId?: string
  ): Promise<SseTicketPayload | null> {
    if (!ticket.startsWith('cf_sse_')) return null;
    const consumed = await this.store.repos.identity.consumeSseTicket(sha256Hex(ticket), expectedScope, runId);
    if (!consumed) return null;

    return {
      userId: consumed.userId,
      email: consumed.email,
      roleId: consumed.roleId,
      permissions: JSON.parse(consumed.permissionsJson) as Permission[],
      scope: consumed.scope,
      runId: consumed.runId ?? undefined,
    };
  }
}
