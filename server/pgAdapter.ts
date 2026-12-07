import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

export interface PostgresHealthStatus {
  configured: boolean;
  connected: boolean;
  version: string | null;
  error: string | null;
  poolTotal: number;
  poolIdle: number;
}

/**
 * Converts SQLite-style `?` positional placeholders to PostgreSQL `$1, $2, ...`
 * while preserving `?` characters inside single-quoted SQL string literals.
 */
export function convertPlaceholdersToPg(sql: string): string {
  let out = '';
  let paramIdx = 0;
  let inSingleQuote = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "'";
        i += 1;
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (!inSingleQuote && ch === '?') {
      paramIdx += 1;
      out += `$${paramIdx}`;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Operational PostgreSQL persistence & HA coordinator adapter.
 * Activated automatically when DATABASE_URL (postgres:// or postgresql://) is configured,
 * allowing multi-node Control Plane clusters to share distributed leader leases and schema migrations.
 */
export class PostgresPersistenceAdapter {
  private pool: Pool | null = null;
  private lastError: string | null = null;
  private cachedVersion: string | null = null;
  private schemaReady = false;

  constructor(connectionString: string | null) {
    if (connectionString && /^postgres(ql)?:\/\//i.test(connectionString.trim())) {
      this.pool = new Pool({
        connectionString: connectionString.trim(),
        max: Number(process.env.CRONFORGE_PG_POOL_MAX || 10),
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 4_000,
      });
      this.pool.on('error', (err) => {
        this.lastError = err.message;
      });
    }
  }

  public isConfigured(): boolean {
    return this.pool !== null;
  }

  public async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    if (!this.pool) {
      throw new Error('PostgreSQL adapter is not configured (set DATABASE_URL=postgresql://...)');
    }
    return this.pool.query<T>(convertPlaceholdersToPg(sql), params);
  }

  public async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) {
      throw new Error('PostgreSQL adapter is not configured');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async probeConnection(): Promise<PostgresHealthStatus> {
    if (!this.pool) {
      return {
        configured: false,
        connected: false,
        version: null,
        error: null,
        poolTotal: 0,
        poolIdle: 0,
      };
    }

    try {
      const res = await this.pool.query<{ version: string }>('SELECT version() AS version');
      this.cachedVersion = res.rows[0]?.version?.split(',')[0] ?? 'PostgreSQL';
      this.lastError = null;
      if (!this.schemaReady) {
        await this.ensureHaSchema();
      }
      return {
        configured: true,
        connected: true,
        version: this.cachedVersion,
        error: null,
        poolTotal: this.pool.totalCount,
        poolIdle: this.pool.idleCount,
      };
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'PostgreSQL connection failed';
      return {
        configured: true,
        connected: false,
        version: this.cachedVersion,
        error: this.lastError,
        poolTotal: this.pool.totalCount,
        poolIdle: this.pool.idleCount,
      };
    }
  }

  public async ensureHaSchema(): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS cluster_leases (
        lease_name TEXT PRIMARY KEY,
        holder_id TEXT NOT NULL,
        acquired_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cluster_audit_mirror (
        id BIGSERIAL PRIMARY KEY,
        ts TIMESTAMPTZ NOT NULL,
        actor_id TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        details_json JSONB NOT NULL,
        ip_address TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        record_hash TEXT NOT NULL
      );
    `);
    this.schemaReady = true;
  }

  /**
   * Atomic distributed leader election lease acquisition/renewal on PostgreSQL.
   * Ensures only one Control Plane instance triggers cron schedules and maintenance sweeps.
   */
  public async acquireOrRenewLease(
    leaseName: string,
    holderId: string,
    ttlMs: number
  ): Promise<{ isLeader: boolean; holderId: string; acquiredAt: string; expiresAt: string }> {
    if (!this.pool) {
      throw new Error('PostgreSQL pool unavailable');
    }
    if (!this.schemaReady) {
      await this.ensureHaSchema();
    }
    const now = new Date();
    const expires = new Date(now.getTime() + ttlMs);
    const res = await this.pool.query<{
      holder_id: string;
      acquired_at: Date | string;
      expires_at: Date | string;
    }>(
      `INSERT INTO cluster_leases (lease_name, holder_id, acquired_at, expires_at)
       VALUES ($1, $2, $3::timestamptz, $4::timestamptz)
       ON CONFLICT (lease_name) DO UPDATE
       SET holder_id = EXCLUDED.holder_id,
           acquired_at = CASE WHEN cluster_leases.holder_id = EXCLUDED.holder_id THEN cluster_leases.acquired_at ELSE EXCLUDED.acquired_at END,
           expires_at = EXCLUDED.expires_at
       WHERE cluster_leases.holder_id = EXCLUDED.holder_id
          OR cluster_leases.expires_at <= $3::timestamptz
       RETURNING holder_id, acquired_at, expires_at`,
      [leaseName, holderId, now.toISOString(), expires.toISOString()]
    );

    if (res.rows.length > 0) {
      const row = res.rows[0];
      return {
        isLeader: row.holder_id === holderId,
        holderId: row.holder_id,
        acquiredAt: new Date(row.acquired_at).toISOString(),
        expiresAt: new Date(row.expires_at).toISOString(),
      };
    }

    const current = await this.pool.query<{
      holder_id: string;
      acquired_at: Date | string;
      expires_at: Date | string;
    }>('SELECT holder_id, acquired_at, expires_at FROM cluster_leases WHERE lease_name = $1', [leaseName]);

    const existing = current.rows[0];
    return {
      isLeader: existing?.holder_id === holderId,
      holderId: existing?.holder_id ?? 'unknown',
      acquiredAt: existing ? new Date(existing.acquired_at).toISOString() : now.toISOString(),
      expiresAt: existing ? new Date(existing.expires_at).toISOString() : expires.toISOString(),
    };
  }

  public async releaseLease(leaseName: string, holderId: string): Promise<void> {
    if (!this.pool || !this.schemaReady) return;
    await this.pool.query('DELETE FROM cluster_leases WHERE lease_name = $1 AND holder_id = $2', [
      leaseName,
      holderId,
    ]);
  }

  public async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end().catch(() => {});
      this.pool = null;
    }
  }
}
