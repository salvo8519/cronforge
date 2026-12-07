import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, CloudDownload, Copy, Download, HardDrive, Layers, OctagonX, RotateCcw, Search } from 'lucide-react';
import { apiRequest, downloadRunLogs, issueSseTicket } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { LogLine, RunItem, WorkflowXcomItem } from '../types';
import { DetailInspector, RightDrawer } from './ui/RightDrawer';
import { formatDateTime, formatDuration, StatusLabel } from './ui/StatusText';
import { useToast } from './ui/ToastContext';

interface LiveLogDrawerProps {
  runId: string | null;
  onClose: () => void;
  canKill: boolean;
  canRun: boolean;
  onRunTriggered?: (newRunId: string) => void;
}

const LOG_ROW_HEIGHT = 22;
const LOG_VIEWPORT_HEIGHT = 440;
const LOG_OVERSCAN = 18;

export function LiveLogDrawer({
  runId,
  onClose,
  canKill,
  canRun,
  onRunTriggered,
}: LiveLogDrawerProps) {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [run, setRun] = useState<RunItem | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [logSource, setLogSource] = useState<'db' | 'db_tail' | 'garage'>('db');
  const [loadingFullArchive, setLoadingFullArchive] = useState(false);
  const [xcomEntries, setXcomEntries] = useState<WorkflowXcomItem[]>([]);
  const [filter, setFilter] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [autoFollow, setAutoFollow] = useState(true);

  const viewportRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!runId) {
      setRun(null);
      setLogs([]);
      setLogSource('db');
      setXcomEntries([]);
      setStreaming(false);
      setScrollTop(0);
      setAutoFollow(true);
      return;
    }

    let closed = false;
    let source: EventSource | null = null;
    const seenIds = new Set<number>();

    const loadXcom = async () => {
      try {
        const items = await apiRequest<WorkflowXcomItem[]>(`/api/v1/runs/${runId}/xcom`);
        if (!closed) {
          setXcomEntries(Array.isArray(items) ? items : []);
        }
      } catch {
        // Non-fatal if run has no XCom entries
      }
    };

    const loadAndStream = async () => {
      try {
        const res = await apiRequest<{ run: RunItem; logs: LogLine[]; source?: 'db' | 'db_tail' | 'garage' }>(
          `/api/v1/runs/${runId}/logs`
        );
        if (closed) return;
        setRun(res.run);
        setLogSource(res.source ?? (res.run.logStorageBackend === 'garage' ? 'db_tail' : 'db'));
        for (const l of res.logs) seenIds.add(l.id);
        setLogs(res.logs);
        setAutoFollow(true);
        void loadXcom();

        if (res.run.status === 'RUNNING' || res.run.status === 'QUEUED') {
          const ticket = await issueSseTicket('run_logs', runId);
          if (closed) return;
          const url = ticket
            ? `/api/v1/runs/${runId}/stream?ticket=${encodeURIComponent(ticket)}`
            : `/api/v1/runs/${runId}/stream`;
          source = new EventSource(url, { withCredentials: true });
          setStreaming(true);

          source.addEventListener('log', (ev) => {
            try {
              const entry = JSON.parse((ev as MessageEvent).data) as LogLine;
              if (seenIds.has(entry.id)) return;
              seenIds.add(entry.id);
              setLogs((prev) => [...prev, entry]);
            } catch {
              // ignore malformed SSE chunk
            }
          });

          source.addEventListener('status', (ev) => {
            try {
              const st = JSON.parse((ev as MessageEvent).data) as {
                status: RunItem['status'];
                exitCode: number | null;
                durationMs: number | null;
                finishedAt: string | null;
              };
              setRun((prev) =>
                prev
                  ? {
                      ...prev,
                      status: st.status,
                      exitCode: st.exitCode,
                      durationMs: st.durationMs,
                      finishedAt: st.finishedAt,
                    }
                  : prev
              );
              if (st.status !== 'RUNNING' && st.status !== 'QUEUED') {
                setStreaming(false);
                source?.close();
                void loadXcom();
              }
            } catch {
              // ignore
            }
          });

          source.onerror = () => {
            setStreaming(false);
          };
        }
      } catch (err) {
        if (!closed) {
          pushToast('error', err instanceof Error ? err.message : 'Failed to load run logs');
        }
      }
    };

    void loadAndStream();

    return () => {
      closed = true;
      source?.close();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [runId, pushToast]);

  const filteredLogs = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((l) => l.line.toLowerCase().includes(q) || l.stream.includes(q));
  }, [logs, filter]);

  // Auto-follow bottom during live streaming or initial load
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !autoFollow) return;
    const targetTop = Math.max(0, filteredLogs.length * LOG_ROW_HEIGHT - el.clientHeight);
    el.scrollTop = targetTop;
    setScrollTop(targetTop);
  }, [filteredLogs.length, autoFollow]);

  const handleViewportScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const nextTop = el.scrollTop;
    const distanceFromBottom = el.scrollHeight - (nextTop + el.clientHeight);
    setAutoFollow(distanceFromBottom <= LOG_ROW_HEIGHT * 2.5);

    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      setScrollTop(nextTop);
    });
  }, []);

  const jumpToBottom = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const targetTop = Math.max(0, filteredLogs.length * LOG_ROW_HEIGHT - el.clientHeight);
    el.scrollTop = targetTop;
    setScrollTop(targetTop);
    setAutoFollow(true);
  }, [filteredLogs.length]);

  const totalHeight = filteredLogs.length * LOG_ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / LOG_ROW_HEIGHT) - LOG_OVERSCAN);
  const visibleCount = Math.ceil(LOG_VIEWPORT_HEIGHT / LOG_ROW_HEIGHT) + LOG_OVERSCAN * 2;
  const endIndex = Math.min(filteredLogs.length, startIndex + visibleCount);
  const visibleSlice = filteredLogs.slice(startIndex, endIndex);
  const topSpacerHeight = startIndex * LOG_ROW_HEIGHT;
  const bottomSpacerHeight = Math.max(0, (filteredLogs.length - endIndex) * LOG_ROW_HEIGHT);

  const handleLoadFullFromGarage = async () => {
    if (!run) return;
    setLoadingFullArchive(true);
    try {
      const res = await apiRequest<{ run: RunItem; logs: LogLine[]; source?: 'db' | 'db_tail' | 'garage' }>(
        `/api/v1/runs/${run.id}/logs?full=1`
      );
      setRun(res.run);
      setLogs(res.logs);
      setLogSource(res.source ?? 'garage');
      pushToast(
        'success',
        lang === 'it'
          ? `Caricate ${res.logs.length.toLocaleString()} righe complete da Garage S3`
          : `Loaded ${res.logs.length.toLocaleString()} archived lines from Garage S3`
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to fetch archived logs');
    } finally {
      setLoadingFullArchive(false);
    }
  };

  const handleKill = async () => {
    if (!run) return;
    try {
      await apiRequest(`/api/v1/runs/${run.id}/kill`, { method: 'POST' });
      pushToast('info', `${t.runs.killProcess}: ${run.id}`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Kill failed');
    }
  };

  const handleRerun = async () => {
    if (!run) return;
    try {
      const next = await apiRequest<RunItem>(`/api/v1/jobs/${run.jobId}/run`, {
        method: 'POST',
        body: { dryRun: run.dryRun, envOverrides: run.envOverrides },
      });
      pushToast('success', `${t.runs.rerun}: ${next.id}`);
      onRunTriggered?.(next.id);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Re-run failed');
    }
  };

  const handleDownload = async () => {
    if (!run) return;
    try {
      const text = await downloadRunLogs(run.id);
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${run.jobId}-${run.id}.log`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      const text = logs.map((l) => `[${l.ts}] [${l.stream.toUpperCase()}] ${l.line}`).join('\n');
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${run.jobId}-${run.id}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  return (
    <RightDrawer
      open={Boolean(runId)}
      onClose={onClose}
      widthClass="max-w-3xl"
      title={run?.jobName || runId || t.runs.openTerminal}
      subtitle={run ? `${run.id} · v${run.version} · ${run.trigger} · ${run.worker}` : undefined}
      headerActions={
        run && (
          <div className="flex items-center gap-1.5">
            {canKill && (run.status === 'RUNNING' || run.status === 'QUEUED') && (
              <button
                type="button"
                onClick={handleKill}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-rose-600 text-white hover:bg-rose-700 cursor-pointer whitespace-nowrap"
              >
                <OctagonX className="w-3.5 h-3.5" />
                {t.runs.killProcess}
              </button>
            )}
            {canRun && (
              <button
                type="button"
                onClick={handleRerun}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[var(--border-default)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t.runs.rerun}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleDownload()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[var(--border-default)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              {t.runs.downloadTxt}
            </button>
          </div>
        )
      }
    >
      {run && (
        <div className="space-y-4">
          <DetailInspector
            items={[
              { label: t.common.status, value: <StatusLabel status={run.status} /> },
              { label: 'Exit Code', value: run.exitCode !== null ? String(run.exitCode) : '—', mono: true },
              { label: 'Duration', value: formatDuration(run.durationMs), mono: true },
              { label: 'Started', value: formatDateTime(run.startedAt, lang), mono: true },
              { label: 'Attempt', value: `${run.attempt} / ${run.maxAttempts}`, mono: true },
              {
                label: 'Engine / Worker',
                value: `${run.executionMode} · ${run.worker}${run.pid ? ` (PID ${run.pid})` : ''}`,
                mono: true,
              },
              ...(run.logStorageBackend === 'garage'
                ? [
                    {
                      label: 'Log Storage',
                      value: `Garage S3 (${(run.logLineCount ?? logs.length).toLocaleString()} lines · ${Math.max(1, Math.round((run.logCompressedBytes ?? 0) / 1024))} KB gzip)`,
                      mono: true,
                    },
                  ]
                : []),
              ...(run.workflowRunId
                ? [{ label: 'Workflow Run', value: run.workflowRunId, mono: true }]
                : []),
              ...(run.correlationId
                ? [{ label: 'Correlation ID', value: run.correlationId, mono: true }]
                : []),
              ...(run.traceId
                ? [
                    {
                      label: 'OTel Trace ID',
                      value: (
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(run.traceId!);
                            pushToast('success', lang === 'it' ? 'Trace ID copiato' : 'Trace ID copied');
                          }}
                          className="inline-flex items-center gap-1.5 font-mono text-xs text-[var(--accent-primary)] hover:underline cursor-pointer"
                          title={run.traceId}
                        >
                          <span>{run.traceId.slice(0, 16)}…</span>
                          <Copy className="w-3 h-3" />
                        </button>
                      ),
                    },
                  ]
                : []),
            ]}
          />

          {run.fallbackReason && (
            <div className="px-3 py-2 rounded-md border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 font-mono">
              SANDBOX FALLBACK · {run.fallbackReason}
            </div>
          )}

          {run.logStorageBackend === 'garage' && logSource === 'db_tail' && (
            <div className="px-3 py-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/70 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-[var(--text-secondary)]">
                <HardDrive className="w-3.5 h-3.5 text-[var(--accent-primary)] shrink-0" />
                <span>
                  {lang === 'it'
                    ? `Log archiviato su Garage S3 (${(run.logLineCount ?? 0).toLocaleString()} righe). Anteprima locale limitata alle ultime ${logs.length} righe.`
                    : `Archived in Garage S3 (${(run.logLineCount ?? 0).toLocaleString()} lines). Showing last ${logs.length} DB preview lines.`}
                </span>
              </div>
              <button
                type="button"
                disabled={loadingFullArchive}
                onClick={() => void handleLoadFullFromGarage()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <CloudDownload className="w-3.5 h-3.5" />
                {loadingFullArchive
                  ? lang === 'it'
                    ? 'Caricamento…'
                    : 'Loading…'
                  : lang === 'it'
                    ? 'Carica log completo da Garage S3'
                    : 'Load Full Log from Garage S3'}
              </button>
            </div>
          )}

          {xcomEntries.length > 0 && (
            <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] overflow-hidden">
              <div className="px-3 py-2 border-b border-[var(--border-divider)] flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  {lang === 'it' ? 'Output & Artefatti Tipizzati (XCom)' : 'Typed Run Outputs & Artifacts (XCom)'}
                </span>
                <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  {xcomEntries.length} {xcomEntries.length === 1 ? 'key' : 'keys'}
                </span>
              </div>
              <div className="divide-y divide-[var(--border-divider)] max-h-44 overflow-y-auto cf-scroll">
                {xcomEntries.map((item) => (
                  <div key={item.id} className="px-3 py-1.5 flex items-start justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <span className="font-mono font-medium text-[var(--text-primary)]">{item.key}</span>
                      <span className="ml-2 font-mono text-[10px] text-[var(--text-muted)]">{item.valueType}</span>
                      {item.redacted && (
                        <span className="ml-2 font-mono text-[10px] text-amber-700 dark:text-amber-400">REDACTED</span>
                      )}
                    </div>
                    <code className="font-mono text-[11px] text-[var(--text-secondary)] break-all text-right max-w-[60%]">
                      {typeof item.value === 'string' ? item.value : JSON.stringify(item.value)}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setScrollTop(0);
                  if (viewportRef.current) viewportRef.current.scrollTop = 0;
                }}
                placeholder={t.runs.searchLogs}
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
              />
            </div>
            <div className="text-xs text-[var(--text-muted)] font-mono flex items-center gap-2.5 tabular-nums">
              <span>{streaming ? t.runs.liveStreaming : t.runs.streamEnded}</span>
              <span>· {filteredLogs.length.toLocaleString()} lines</span>
              {!autoFollow && filteredLogs.length > 0 && (
                <button
                  type="button"
                  onClick={jumpToBottom}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
                >
                  <ArrowDown className="w-3 h-3" />
                  {lang === 'it' ? 'In fondo' : 'Tail'}
                </button>
              )}
            </div>
          </div>

          <div
            ref={viewportRef}
            onScroll={handleViewportScroll}
            className="rounded-lg border border-[#293545] bg-[#0f141a] text-[#e2e8f0] font-mono text-xs p-2.5 overflow-y-auto overflow-x-auto cf-scroll"
            style={{ height: `${LOG_VIEWPORT_HEIGHT}px` }}
          >
            {filteredLogs.length === 0 ? (
              <div className="text-[#7c8da3] py-6 text-center">{t.common.noData}</div>
            ) : (
              <div style={{ minHeight: `${totalHeight}px` }}>
                {topSpacerHeight > 0 && <div style={{ height: `${topSpacerHeight}px` }} aria-hidden="true" />}
                {visibleSlice.map((entry, offset) => (
                  <div
                    key={`${entry.id}-${startIndex + offset}`}
                    style={{ height: `${LOG_ROW_HEIGHT}px`, lineHeight: `${LOG_ROW_HEIGHT}px` }}
                    className="flex items-center gap-3 hover:bg-white/5 px-1 rounded whitespace-nowrap"
                  >
                    <span className="text-[#475569] select-none shrink-0 w-10 text-right tabular-nums text-[10px]">
                      {startIndex + offset + 1}
                    </span>
                    <span className="text-[#64748b] select-none shrink-0 tabular-nums">
                      {entry.ts.slice(11, 23)}
                    </span>
                    <span
                      className={`uppercase text-[10px] w-12 shrink-0 select-none ${
                        entry.stream === 'stderr'
                          ? 'text-rose-400'
                          : entry.stream === 'system'
                            ? 'text-blue-400'
                            : 'text-emerald-400'
                      }`}
                    >
                      {entry.stream}
                    </span>
                    <span
                      className={`whitespace-pre ${
                        entry.stream === 'stderr'
                          ? 'text-rose-200'
                          : entry.stream === 'system'
                            ? 'text-slate-400'
                            : 'text-slate-100'
                      }`}
                    >
                      {entry.line}
                    </span>
                  </div>
                ))}
                {bottomSpacerHeight > 0 && <div style={{ height: `${bottomSpacerHeight}px` }} aria-hidden="true" />}
              </div>
            )}
          </div>
        </div>
      )}
    </RightDrawer>
  );
}
