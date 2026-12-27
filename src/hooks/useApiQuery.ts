import { useCallback, useEffect, useRef, useState } from 'react';

export interface ApiQueryError {
  status?: number;
  code?: string;
  message: string;
}

export interface UseApiQueryOptions {
  enabled?: boolean;
  pollIntervalMs?: number | null;
}

export interface UseApiQueryResult<T> {
  data: T | null;
  loading: boolean;
  refreshing: boolean;
  error: ApiQueryError | null;
  reload: () => Promise<void>;
  setData: React.Dispatch<React.SetStateAction<T | null>>;
}

function normalizeQueryError(err: unknown): ApiQueryError {
  if (err && typeof err === 'object') {
    const rec = err as { status?: unknown; code?: unknown; message?: unknown };
    return {
      status: typeof rec.status === 'number' ? rec.status : undefined,
      code: typeof rec.code === 'string' ? rec.code : undefined,
      message: typeof rec.message === 'string' ? rec.message : 'Request failed',
    };
  }
  return { message: err instanceof Error ? err.message : String(err) };
}

/**
 * Reusable asynchronous query hook with cancellation guard, silent refresh state,
 * and optional polling interval.
 */
export function useApiQuery<T>(
  fetcher: () => Promise<T>,
  deps: ReadonlyArray<unknown> = [],
  options: UseApiQueryOptions = {},
): UseApiQueryResult<T> {
  const { enabled = true, pollIntervalMs = null } = options;
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<ApiQueryError | null>(null);

  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const execute = useCallback(async (isBackgroundRefresh: boolean) => {
    const reqId = ++requestIdRef.current;
    if (isBackgroundRefresh && hasLoadedOnceRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    try {
      const next = await fetcherRef.current();
      if (!mountedRef.current || reqId !== requestIdRef.current) return;
      hasLoadedOnceRef.current = true;
      setData(next);
      setError(null);
    } catch (err) {
      if (!mountedRef.current || reqId !== requestIdRef.current) return;
      setError(normalizeQueryError(err));
    } finally {
      if (mountedRef.current && reqId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const reload = useCallback(() => execute(true), [execute]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    void execute(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, execute, ...deps]);

  useEffect(() => {
    if (!enabled || !pollIntervalMs || pollIntervalMs <= 0) return;
    const timer = window.setInterval(() => {
      void execute(true);
    }, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, pollIntervalMs, execute]);

  return { data, loading, refreshing, error, reload, setData };
}
