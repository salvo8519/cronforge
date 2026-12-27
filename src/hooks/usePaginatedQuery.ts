import { useCallback, useMemo, useState } from 'react';
import type { PaginationMeta } from '../types.js';
import { type UseApiQueryOptions, useApiQuery } from './useApiQuery.js';

export interface PaginatedResponse<T> {
  items: T[];
  pagination: PaginationMeta;
}

export interface UsePaginatedQueryOptions extends UseApiQueryOptions {
  initialPage?: number;
  initialPageSize?: number;
  initialSearch?: string;
}

export interface UsePaginatedQueryResult<T> {
  items: T[];
  pagination: PaginationMeta;
  page: number;
  pageSize: number;
  search: string;
  loading: boolean;
  refreshing: boolean;
  error: { status?: number; code?: string; message: string } | null;
  setPage: (nextPage: number) => void;
  setPageSize: (nextPageSize: number) => void;
  setSearch: (nextSearch: string) => void;
  reload: () => Promise<void>;
}

const EMPTY_PAGINATION: PaginationMeta = {
  page: 1,
  pageSize: 25,
  total: 0,
  totalPages: 1,
};

/**
 * Reusable pagination + search state wrapper built on top of useApiQuery.
 */
export function usePaginatedQuery<T>(
  fetcher: (params: { page: number; pageSize: number; search: string }) => Promise<PaginatedResponse<T>>,
  deps: ReadonlyArray<unknown> = [],
  options: UsePaginatedQueryOptions = {},
): UsePaginatedQueryResult<T> {
  const {
    initialPage = 1,
    initialPageSize = 25,
    initialSearch = '',
    enabled = true,
    pollIntervalMs = null,
  } = options;

  const [page, setPageState] = useState(initialPage);
  const [pageSize, setPageSizeState] = useState(initialPageSize);
  const [search, setSearchState] = useState(initialSearch);

  const query = useApiQuery<PaginatedResponse<T>>(
    () => fetcher({ page, pageSize, search }),
    [page, pageSize, search, ...deps],
    { enabled, pollIntervalMs },
  );

  const setPage = useCallback((nextPage: number) => {
    setPageState(Math.max(1, Math.trunc(nextPage)));
  }, []);

  const setPageSize = useCallback((nextSize: number) => {
    setPageSizeState(Math.max(1, Math.trunc(nextSize)));
    setPageState(1);
  }, []);

  const setSearch = useCallback((nextSearch: string) => {
    setSearchState(nextSearch);
    setPageState(1);
  }, []);

  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  const pagination = useMemo(
    () => query.data?.pagination ?? { ...EMPTY_PAGINATION, page, pageSize },
    [query.data, page, pageSize],
  );

  return {
    items,
    pagination,
    page,
    pageSize,
    search,
    loading: query.loading,
    refreshing: query.refreshing,
    error: query.error,
    setPage,
    setPageSize,
    setSearch,
    reload: query.reload,
  };
}
