import { and, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import type { DatabaseHandle } from '../client.js';
import { apiKeys, roles, sessions, sseTickets, users } from '../schema/index.js';

export interface RoleRow {
  id: string;
  name: string;
  description: string;
  permissionsJson: string;
  isSystem: number;
}

export interface UserWithRoleRow {
  id: string;
  email: string;
  fullName: string;
  passwordHash: string;
  roleId: string;
  active: number;
  createdAt: string;
  lastLoginAt: string | null;
  roleName?: string;
  permissionsJson?: string;
}

export interface SessionWithUserRow {
  tokenHash: string;
  csrfToken: string;
  expiresAt: string;
  userId: string;
  email: string;
  fullName: string;
  roleId: string;
  active: number;
  permissionsJson: string;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopesJson: string;
  rateLimitTier: string;
  createdBy: string;
  revoked: number;
  lastUsedAt: string | null;
  createdAt: string;
}

export class IdentityRepository {
  constructor(private readonly handle: DatabaseHandle) {}

  // ==================== ROLES ====================

  public async listRoles(): Promise<RoleRow[]> {
    return this.handle.withAppTransaction(async (tx) => {
      return tx.select().from(roles).orderBy(roles.isSystem, roles.name);
    });
  }

  public async getRoleById(id: string): Promise<RoleRow | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(roles).where(eq(roles.id, id)).limit(1);
      return rows[0] ?? null;
    });
  }

  public async listRolesWithCounts(): Promise<Array<RoleRow & { userCount: number }>> {
    return this.handle.withAppTransaction(async (tx) => {
      const res = await tx.execute(sql`
        SELECT r.id, r.name, r.description, r.permissions_json, r.is_system,
               COUNT(u.id)::int AS user_count
        FROM roles r
        LEFT JOIN users u ON u.role_id = r.id
        GROUP BY r.id
        ORDER BY r.is_system DESC, r.id ASC
      `);
      const rows = (res as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
      return rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        description: String(r.description),
        permissionsJson: String(r.permissions_json),
        isSystem: Number(r.is_system ?? 0),
        userCount: Number(r.user_count ?? 0),
      }));
    });
  }

  public async createRole(input: RoleRow): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(roles).values(input).onConflictDoNothing();
    });
  }

  public async insertRoleStrict(input: RoleRow): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(roles).values(input);
    });
  }

  public async updateRole(
    id: string,
    patch: Partial<Pick<RoleRow, 'name' | 'description' | 'permissionsJson'>>
  ): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx.update(roles).set(patch).where(eq(roles.id, id)).returning({ id: roles.id });
      return updated.length > 0;
    });
  }

  public async deleteRole(id: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const deleted = await tx.delete(roles).where(eq(roles.id, id)).returning({ id: roles.id });
      return deleted.length > 0;
    });
  }

  public async countUsersByRole(roleId: string): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(eq(users.roleId, roleId));
      return Number(rows[0]?.count ?? 0);
    });
  }

  public async countRoles(): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select({ count: sql<number>`count(*)::int` }).from(roles);
      return Number(rows[0]?.count ?? 0);
    });
  }

  public async countUsers(): Promise<number> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select({ count: sql<number>`count(*)::int` }).from(users);
      return Number(rows[0]?.count ?? 0);
    });
  }

  // ==================== USERS ====================

  public async listUsers(): Promise<UserWithRoleRow[]> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          id: users.id,
          email: users.email,
          fullName: users.fullName,
          passwordHash: users.passwordHash,
          roleId: users.roleId,
          active: users.active,
          createdAt: users.createdAt,
          lastLoginAt: users.lastLoginAt,
          roleName: roles.name,
          permissionsJson: roles.permissionsJson,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .orderBy(users.createdAt);

      return rows.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
        lastLoginAt: r.lastLoginAt ? r.lastLoginAt.toISOString() : null,
      }));
    });
  }

  public async getUserById(id: string): Promise<UserWithRoleRow | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          id: users.id,
          email: users.email,
          fullName: users.fullName,
          passwordHash: users.passwordHash,
          roleId: users.roleId,
          active: users.active,
          createdAt: users.createdAt,
          lastLoginAt: users.lastLoginAt,
          roleName: roles.name,
          permissionsJson: roles.permissionsJson,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(eq(users.id, id))
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        ...r,
        createdAt: r.createdAt.toISOString(),
        lastLoginAt: r.lastLoginAt ? r.lastLoginAt.toISOString() : null,
      };
    });
  }

  public async getUserByEmail(email: string): Promise<UserWithRoleRow | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          id: users.id,
          email: users.email,
          fullName: users.fullName,
          passwordHash: users.passwordHash,
          roleId: users.roleId,
          active: users.active,
          createdAt: users.createdAt,
          lastLoginAt: users.lastLoginAt,
          roleName: roles.name,
          permissionsJson: roles.permissionsJson,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(sql`lower(${users.email}) = lower(${email})`)
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        ...r,
        createdAt: r.createdAt.toISOString(),
        lastLoginAt: r.lastLoginAt ? r.lastLoginAt.toISOString() : null,
      };
    });
  }

  public async getFirstActiveUserByRole(roleId: string): Promise<UserWithRoleRow | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          id: users.id,
          email: users.email,
          fullName: users.fullName,
          passwordHash: users.passwordHash,
          roleId: users.roleId,
          active: users.active,
          createdAt: users.createdAt,
          lastLoginAt: users.lastLoginAt,
          roleName: roles.name,
          permissionsJson: roles.permissionsJson,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(and(eq(users.roleId, roleId), eq(users.active, 1)))
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        ...r,
        createdAt: r.createdAt.toISOString(),
        lastLoginAt: r.lastLoginAt ? r.lastLoginAt.toISOString() : null,
      };
    });
  }

  public async createUser(input: {
    id: string;
    email: string;
    fullName: string;
    passwordHash: string;
    roleId: string;
    active?: number;
    createdAt?: Date;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx
        .insert(users)
        .values({
          id: input.id,
          email: input.email,
          fullName: input.fullName,
          passwordHash: input.passwordHash,
          roleId: input.roleId,
          active: input.active ?? 1,
          createdAt: input.createdAt ?? new Date(),
        })
        .onConflictDoNothing();
    });
  }

  public async insertUserStrict(input: {
    id: string;
    email: string;
    fullName: string;
    passwordHash: string;
    roleId: string;
    active?: number;
    createdAt?: Date;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(users).values({
        id: input.id,
        email: input.email,
        fullName: input.fullName,
        passwordHash: input.passwordHash,
        roleId: input.roleId,
        active: input.active ?? 1,
        createdAt: input.createdAt ?? new Date(),
      });
    });
  }

  public async updateUser(
    id: string,
    patch: Partial<{ fullName: string; roleId: string; active: number; passwordHash: string }>
  ): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx.update(users).set(patch).where(eq(users.id, id)).returning({ id: users.id });
      return updated.length > 0;
    });
  }

  public async touchLastLogin(userId: string, at = new Date()): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.update(users).set({ lastLoginAt: at }).where(eq(users.id, userId));
    });
  }

  // ==================== SESSIONS ====================

  public async createSession(input: {
    tokenHash: string;
    userId: string;
    csrfToken: string;
    createdAt: Date;
    expiresAt: Date;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(sessions).values(input);
    });
  }

  public async getSessionWithUser(tokenHash: string): Promise<SessionWithUserRow | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({
          tokenHash: sessions.tokenHash,
          csrfToken: sessions.csrfToken,
          expiresAt: sessions.expiresAt,
          userId: users.id,
          email: users.email,
          fullName: users.fullName,
          roleId: users.roleId,
          active: users.active,
          permissionsJson: roles.permissionsJson,
        })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(eq(sessions.tokenHash, tokenHash))
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        ...r,
        expiresAt: r.expiresAt.toISOString(),
      };
    });
  }

  public async hasValidSession(tokenHash: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx
        .select({ tokenHash: sessions.tokenHash })
        .from(sessions)
        .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())))
        .limit(1);
      return rows.length > 0;
    });
  }

  public async deleteSession(tokenHash: string): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    });
  }

  // ==================== API KEYS ====================

  public async listApiKeys(): Promise<ApiKeyRow[]> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(apiKeys).orderBy(desc(apiKeys.createdAt));
      return rows.map((r) => ({
        ...r,
        lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  public async getApiKeyByHash(keyHash: string): Promise<ApiKeyRow | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const rows = await tx.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash)).limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        ...r,
        lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  public async createApiKey(input: {
    id: string;
    name: string;
    keyPrefix: string;
    keyHash: string;
    scopesJson: string;
    rateLimitTier: string;
    createdBy: string;
    createdAt: Date;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.insert(apiKeys).values({ ...input, revoked: 0 });
    });
  }

  public async revokeApiKey(id: string): Promise<boolean> {
    return this.handle.withAppTransaction(async (tx) => {
      const updated = await tx
        .update(apiKeys)
        .set({ revoked: 1 })
        .where(eq(apiKeys.id, id))
        .returning({ id: apiKeys.id });
      return updated.length > 0;
    });
  }

  public async touchApiKeyLastUsed(id: string, at = new Date()): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      await tx.update(apiKeys).set({ lastUsedAt: at }).where(eq(apiKeys.id, id));
    });
  }

  // ==================== HA SINGLE-USE SSE TICKETS ====================

  public async createSseTicket(input: {
    ticketHash: string;
    userId: string;
    scope: 'events' | 'run_logs';
    runId?: string;
    createdAt: Date;
    expiresAt: Date;
  }): Promise<void> {
    await this.handle.withAppTransaction(async (tx) => {
      // Opportunistically clean expired tickets
      await tx.delete(sseTickets).where(lt(sseTickets.expiresAt, new Date()));
      await tx.insert(sseTickets).values({
        ticketHash: input.ticketHash,
        userId: input.userId,
        scope: input.scope,
        runId: input.runId ?? null,
        createdAt: input.createdAt,
        expiresAt: input.expiresAt,
        consumedAt: null,
      });
    });
  }

  /**
   * Atomically consumes a single-use SSE ticket across multi-replica deployments.
   * Returns the associated active user + role permissions if valid, or null if expired/already consumed/mismatched.
   */
  public async consumeSseTicket(
    ticketHash: string,
    expectedScope: 'events' | 'run_logs',
    runId?: string
  ): Promise<{
    userId: string;
    email: string;
    fullName: string;
    roleId: string;
    permissionsJson: string;
    scope: 'events' | 'run_logs';
    runId: string | null;
  } | null> {
    return this.handle.withAppTransaction(async (tx) => {
      const now = new Date();
      const consumed = await tx
        .update(sseTickets)
        .set({ consumedAt: now })
        .where(
          and(
            eq(sseTickets.ticketHash, ticketHash),
            isNull(sseTickets.consumedAt),
            gt(sseTickets.expiresAt, now)
          )
        )
        .returning();

      const ticket = consumed[0];
      if (!ticket) return null;
      if (ticket.scope !== expectedScope) return null;
      if (expectedScope === 'run_logs' && ticket.runId && runId && ticket.runId !== runId) {
        return null;
      }

      const userRows = await tx
        .select({
          userId: users.id,
          email: users.email,
          fullName: users.fullName,
          roleId: users.roleId,
          active: users.active,
          permissionsJson: roles.permissionsJson,
        })
        .from(users)
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(eq(users.id, ticket.userId))
        .limit(1);

      const user = userRows[0];
      if (!user || !user.active) return null;

      return {
        userId: user.userId,
        email: user.email,
        fullName: user.fullName,
        roleId: user.roleId,
        permissionsJson: user.permissionsJson,
        scope: expectedScope,
        runId: ticket.runId,
      };
    });
  }
}
