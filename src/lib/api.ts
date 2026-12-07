export interface ApiEnvelope<T> {
  api_version: 'v1';
  request_id: string;
  timestamp: string;
  success: boolean;
  data: T;
  meta?: Record<string, unknown>;
  error: {
    code: string;
    message: string;
    details?: unknown;
  } | null;
}

// Session & CSRF tokens held strictly in JS memory (never persisted in localStorage/sessionStorage)
let inMemorySessionToken: string | null = null;
let inMemoryCsrfToken: string | null = null;

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function setAuthTokens(sessionToken: string | null, csrfToken: string | null): void {
  inMemorySessionToken = sessionToken;
  inMemoryCsrfToken = csrfToken;
}

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorizedIfSessionExpired(path: string, status: number): void {
  if (status !== 401) return;
  if (path.startsWith('/api/v1/auth/')) return;
  inMemorySessionToken = null;
  inMemoryCsrfToken = null;
  for (const listener of unauthorizedListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

export async function issueSseTicket(scope: 'events' | 'run_logs', runId?: string): Promise<string | null> {
  try {
    const res = await apiRequest<{ ticket: string; expiresAt: string; ttlSeconds: number }>(
      '/api/v1/events/ticket',
      {
        method: 'POST',
        body: runId ? { scope, runId } : { scope },
      }
    );
    return res.ticket;
  } catch {
    return null;
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function apiRequestWithMeta<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    signal?: AbortSignal;
  } = {}
): Promise<{ data: T; meta?: Record<string, unknown> }> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    'X-Requested-With': 'CronForge',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (inMemorySessionToken) {
    headers['Authorization'] = `Bearer ${inMemorySessionToken}`;
  }
  if (inMemoryCsrfToken && method !== 'GET') {
    headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }

  const response = await fetch(path, {
    method,
    headers,
    credentials: 'include',
    signal: options.signal,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const payload = (await response.json().catch(() => null)) as ApiEnvelope<T> | null;
  if (!response.ok || !payload?.success) {
    notifyUnauthorizedIfSessionExpired(path, response.status);
    throw new ApiError(
      response.status,
      payload?.error?.code ?? 'HTTP_ERROR',
      payload?.error?.message ?? `Request failed (${response.status})`
    );
  }
  return { data: payload.data, meta: payload.meta };
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const res = await apiRequestWithMeta<T>(path, options);
  return res.data;
}

export async function downloadRunLogs(runId: string): Promise<string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'CronForge',
  };
  if (inMemorySessionToken) {
    headers['Authorization'] = `Bearer ${inMemorySessionToken}`;
  }
  const res = await fetch(`/api/v1/runs/${encodeURIComponent(runId)}/logs/download`, {
    method: 'GET',
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    notifyUnauthorizedIfSessionExpired('/api/v1/runs', res.status);
    throw new ApiError(res.status, 'DOWNLOAD_FAILED', `Failed to download logs (${res.status})`);
  }
  return res.text();
}
