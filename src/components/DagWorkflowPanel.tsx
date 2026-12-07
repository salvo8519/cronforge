import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GitBranch, Layers, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { DagCondition, DagGraphSnapshot, DagJoinMode, JobItem, WorkflowXcomItem } from '../types';
import { DataTable, type DataTableColumn } from './ui/DataTable';
import { SectionCard } from './ui/PageHeader';
import { formatDateTime, StatusLabel } from './ui/StatusText';
import { useToast } from './ui/ToastContext';

interface DagWorkflowPanelProps {
  jobs: JobItem[];
  canWrite: boolean;
  canRun: boolean;
  lang: 'it' | 'en';
  onOpenLogs: (runId: string) => void;
}

const NODE_WIDTH = 216;
const NODE_HEIGHT = 76;
const COL_GAP = 88;
const ROW_GAP = 24;
const PAD_X = 24;
const PAD_Y = 24;

export function DagWorkflowPanel({
  jobs,
  canWrite,
  canRun,
  lang,
  onOpenLogs,
}: DagWorkflowPanelProps) {
  const { pushToast } = useToast();
  const [graph, setGraph] = useState<DagGraphSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [parentJobId, setParentJobId] = useState('');
  const [childJobId, setChildJobId] = useState('');
  const [condition, setCondition] = useState<DagCondition>('ON_SUCCESS');
  const [joinMode, setJoinMode] = useState<DagJoinMode>('ALL_PARENTS');
  const [submitting, setSubmitting] = useState(false);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null);
  const [workflowXcom, setWorkflowXcom] = useState<WorkflowXcomItem[]>([]);
  const [loadingXcom, setLoadingXcom] = useState(false);
  const dispatchRefreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (dispatchRefreshTimerRef.current !== null) {
        window.clearTimeout(dispatchRefreshTimerRef.current);
      }
    };
  }, []);

  const handleInspectWorkflowXcom = async (workflowRunId: string) => {
    setSelectedWorkflowId(workflowRunId);
    setLoadingXcom(true);
    try {
      const items = await apiRequest<WorkflowXcomItem[]>(
        `/api/v1/workflows/${encodeURIComponent(workflowRunId)}/xcom`
      );
      setWorkflowXcom(Array.isArray(items) ? items : []);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load workflow XCom artifacts');
      setWorkflowXcom([]);
    } finally {
      setLoadingXcom(false);
    }
  };

  const loadGraph = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<DagGraphSnapshot>('/api/v1/dag/graph');
      setGraph(data);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load DAG graph');
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    if (jobs.length >= 2 && !parentJobId && !childJobId) {
      setParentJobId(jobs[0].id);
      setChildJobId(jobs[1].id);
    }
  }, [jobs, parentJobId, childJobId]);

  const jobMap = useMemo(() => new Map(jobs.map((j) => [j.id, j])), [jobs]);

  const handleAddDependency = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parentJobId || !childJobId) return;
    setSubmitting(true);
    try {
      await apiRequest('/api/v1/dag/dependencies', {
        method: 'POST',
        body: { parentJobId, childJobId, condition, joinMode },
      });
      pushToast('success', lang === 'it' ? 'Dipendenza DAG aggiunta' : 'DAG dependency added');
      await loadGraph();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to add dependency');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteDependency = async (depId: string) => {
    try {
      await apiRequest(`/api/v1/dag/dependencies/${depId}`, { method: 'DELETE' });
      pushToast('info', lang === 'it' ? 'Dipendenza rimossa' : 'Dependency removed');
      await loadGraph();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to remove dependency');
    }
  };

  const handleAsyncDispatch = async (jobId: string, jobName: string) => {
    try {
      const res = await apiRequest<{ runId: string; workflowRunId: string | null }>(`/api/v1/jobs/${jobId}/dispatch`, {
        method: 'POST',
        body: {},
      });
      pushToast(
        'success',
        lang === 'it'
          ? `Workflow avviato (${jobName}) → ${res.runId}`
          : `Workflow dispatched (${jobName}) → ${res.runId}`
      );
      onOpenLogs(res.runId);
      if (dispatchRefreshTimerRef.current !== null) {
        window.clearTimeout(dispatchRefreshTimerRef.current);
      }
      dispatchRefreshTimerRef.current = window.setTimeout(() => {
        dispatchRefreshTimerRef.current = null;
        void loadGraph();
      }, 1200);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Dispatch failed');
    }
  };

  // Compute deterministic left-to-right coordinates for connected nodes (or all nodes if no edges yet)
  const layout = useMemo(() => {
    if (!graph) {
      return { positions: new Map<string, { x: number; y: number }>(), width: 640, height: 200, visibleNodes: [] };
    }
    const connectedIds = new Set<string>();
    for (const edge of graph.edges) {
      connectedIds.add(edge.parentJobId);
      connectedIds.add(edge.childJobId);
    }
    const visibleNodes =
      connectedIds.size > 0 ? graph.nodes.filter((n) => connectedIds.has(n.id)) : graph.nodes.slice(0, 8);

    const byLevel = new Map<number, typeof visibleNodes>();
    for (const node of visibleNodes) {
      const arr = byLevel.get(node.level) ?? [];
      arr.push(node);
      byLevel.set(node.level, arr);
    }

    const levels = Array.from(byLevel.keys()).sort((a, b) => a - b);
    const positions = new Map<string, { x: number; y: number }>();
    let maxRows = 1;

    levels.forEach((lvl, colIdx) => {
      const colNodes = byLevel.get(lvl) ?? [];
      maxRows = Math.max(maxRows, colNodes.length);
      colNodes.forEach((node, rowIdx) => {
        positions.set(node.id, {
          x: PAD_X + colIdx * (NODE_WIDTH + COL_GAP),
          y: PAD_Y + rowIdx * (NODE_HEIGHT + ROW_GAP),
        });
      });
    });

    const width = Math.max(640, PAD_X * 2 + Math.max(1, levels.length) * NODE_WIDTH + Math.max(0, levels.length - 1) * COL_GAP);
    const height = Math.max(180, PAD_Y * 2 + maxRows * NODE_HEIGHT + Math.max(0, maxRows - 1) * ROW_GAP);

    return { positions, width, height, visibleNodes };
  }, [graph]);

  const edgeColumns: DataTableColumn<DagGraphSnapshot['edges'][number]>[] = [
    {
      key: 'parent',
      header: lang === 'it' ? 'Job Padre (Upstream)' : 'Parent Job (Upstream)',
      render: (e) => {
        const j = jobMap.get(e.parentJobId);
        return (
          <div className="text-xs">
            <div className="font-medium text-[var(--text-primary)]">{j?.name ?? e.parentJobId}</div>
            <div className="font-mono text-[11px] text-[var(--text-muted)]">{j?.slug ?? e.parentJobId}</div>
          </div>
        );
      },
    },
    {
      key: 'child',
      header: lang === 'it' ? 'Job Figlio (Downstream)' : 'Child Job (Downstream)',
      render: (e) => {
        const j = jobMap.get(e.childJobId);
        return (
          <div className="text-xs">
            <div className="font-medium text-[var(--text-primary)]">{j?.name ?? e.childJobId}</div>
            <div className="font-mono text-[11px] text-[var(--text-muted)]">{j?.slug ?? e.childJobId}</div>
          </div>
        );
      },
    },
    {
      key: 'condition',
      header: lang === 'it' ? 'Condizione' : 'Condition',
      render: (e) => (
        <span
          className={`font-mono text-xs font-medium ${
            e.condition === 'ON_SUCCESS'
              ? 'text-emerald-700 dark:text-emerald-400'
              : e.condition === 'ON_FAILURE'
                ? 'text-rose-700 dark:text-rose-400'
                : 'text-[var(--accent-primary)]'
          }`}
        >
          {e.condition}
        </span>
      ),
    },
    {
      key: 'joinMode',
      header: lang === 'it' ? 'Join Parallelo' : 'Parallel Join',
      render: (e) => <span className="font-mono text-xs text-[var(--text-secondary)]">{e.joinMode}</span>,
    },
    {
      key: 'actions',
      header: lang === 'it' ? 'Azioni' : 'Actions',
      align: 'right',
      render: (e) =>
        canWrite ? (
          <button
            type="button"
            onClick={() => void handleDeleteDependency(e.id)}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-[var(--border-default)] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            {lang === 'it' ? 'Rimuovi' : 'Remove'}
          </button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-5">
      <SectionCard
        title={lang === 'it' ? 'Workflow DAG & Dipendenze Parallele' : 'Workflow DAG & Parallel Dependencies'}
        description={
          lang === 'it'
            ? 'Concatena job con rami paralleli (fan-out) e sincronizzazione ALL_PARENTS / ANY_PARENT (fan-in). I cicli sono prevenuti automaticamente.'
            : 'Chain jobs with parallel branches (fan-out) and ALL_PARENTS / ANY_PARENT synchronization (fan-in). Cycles are rejected automatically.'
        }
        headerRight={
          <button
            type="button"
            onClick={() => void loadGraph()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {lang === 'it' ? 'Aggiorna' : 'Refresh'}
          </button>
        }
      >
        {canWrite && (
          <form
            onSubmit={handleAddDependency}
            className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 pb-4 mb-5 border-b border-[var(--border-divider)]"
          >
            <select
              value={parentJobId}
              onChange={(e) => setParentJobId(e.target.value)}
              aria-label="Parent job"
              className="px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            >
              <option value="">{lang === 'it' ? 'Seleziona Padre...' : 'Select Parent...'}</option>
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name}
                </option>
              ))}
            </select>

            <select
              value={childJobId}
              onChange={(e) => setChildJobId(e.target.value)}
              aria-label="Child job"
              className="px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            >
              <option value="">{lang === 'it' ? 'Seleziona Figlio...' : 'Select Child...'}</option>
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name}
                </option>
              ))}
            </select>

            <select
              value={condition}
              onChange={(e) => setCondition(e.target.value as DagCondition)}
              aria-label="Trigger condition"
              className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            >
              <option value="ON_SUCCESS">ON_SUCCESS</option>
              <option value="ON_FAILURE">ON_FAILURE</option>
              <option value="ALWAYS">ALWAYS</option>
            </select>

            <select
              value={joinMode}
              onChange={(e) => setJoinMode(e.target.value as DagJoinMode)}
              aria-label="Join mode"
              className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
            >
              <option value="ALL_PARENTS">ALL_PARENTS (fan-in)</option>
              <option value="ANY_PARENT">ANY_PARENT (first ready)</option>
            </select>

            <button
              type="submit"
              disabled={submitting || !parentJobId || !childJobId}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {lang === 'it' ? 'Collega Job' : 'Link Jobs'}
            </button>
          </form>
        )}

        {/* Interactive Layered SVG DAG Canvas */}
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] overflow-x-auto cf-scroll">
          {layout.visibleNodes.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              <GitBranch className="w-5 h-5 mx-auto mb-2 opacity-60" />
              {lang === 'it'
                ? 'Nessun job configurato per il grafo DAG.'
                : 'No jobs available for the DAG graph.'}
            </div>
          ) : (
            <div className="relative" style={{ width: layout.width, height: layout.height }}>
              <svg
                width={layout.width}
                height={layout.height}
                className="absolute inset-0 pointer-events-none"
                aria-hidden="true"
              >
                <defs>
                  <marker id="cf-arrow-ok" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
                  </marker>
                  <marker id="cf-arrow-fail" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#f43f5e" />
                  </marker>
                  <marker id="cf-arrow-any" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#2563eb" />
                  </marker>
                </defs>
                {(graph?.edges ?? []).map((edge) => {
                  const from = layout.positions.get(edge.parentJobId);
                  const to = layout.positions.get(edge.childJobId);
                  if (!from || !to) return null;
                  const x1 = from.x + NODE_WIDTH;
                  const y1 = from.y + NODE_HEIGHT / 2;
                  const x2 = to.x;
                  const y2 = to.y + NODE_HEIGHT / 2;
                  const midX = (x1 + x2) / 2;
                  const stroke =
                    edge.condition === 'ON_SUCCESS'
                      ? '#10b981'
                      : edge.condition === 'ON_FAILURE'
                        ? '#f43f5e'
                        : '#2563eb';
                  const marker =
                    edge.condition === 'ON_SUCCESS'
                      ? 'url(#cf-arrow-ok)'
                      : edge.condition === 'ON_FAILURE'
                        ? 'url(#cf-arrow-fail)'
                        : 'url(#cf-arrow-any)';
                  return (
                    <g key={edge.id}>
                      <path
                        d={`M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={1.75}
                        strokeDasharray={edge.condition === 'ON_FAILURE' ? '5 3' : undefined}
                        markerEnd={marker}
                      />
                    </g>
                  );
                })}
              </svg>

              {layout.visibleNodes.map((node) => {
                const pos = layout.positions.get(node.id);
                if (!pos) return null;
                return (
                  <div
                    key={node.id}
                    style={{
                      left: pos.x,
                      top: pos.y,
                      width: NODE_WIDTH,
                      height: NODE_HEIGHT,
                    }}
                    className="absolute rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 flex flex-col justify-between hover:border-[var(--accent-primary)] transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--text-primary)] truncate" title={node.name}>
                          {node.name}
                        </div>
                        <div className="font-mono text-[10px] text-[var(--text-muted)] truncate">
                          L{node.level} · {node.runtime}
                        </div>
                      </div>
                      {canRun && node.level === 0 && (
                        <button
                          type="button"
                          onClick={() => void handleAsyncDispatch(node.id, node.name)}
                          title={lang === 'it' ? 'Avvia workflow asincrono (202)' : 'Dispatch async workflow (202)'}
                          className="p-1 rounded border border-[var(--border-default)] text-[var(--accent-primary)] hover:bg-[var(--accent-soft)] cursor-pointer shrink-0"
                        >
                          <Play className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <StatusLabel status={node.lastRunStatus ?? node.status} />
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">{node.cronExpression}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SectionCard>

      <SectionCard title={lang === 'it' ? 'Regole di Dipendenza Attive' : 'Active Dependency Rules'} noPadding>
        <DataTable
          columns={edgeColumns}
          rows={graph?.edges ?? []}
          rowKey={(e) => e.id}
          loading={loading}
          emptyMessage={
            lang === 'it'
              ? 'Nessuna dipendenza configurata. Usa il modulo sopra per concatenare i job.'
              : 'No dependencies configured yet. Use the form above to chain jobs.'
          }
        />
      </SectionCard>

      {(graph?.recentWorkflows.length ?? 0) > 0 && (
        <SectionCard title={lang === 'it' ? 'Esecuzioni Workflow Recenti' : 'Recent Workflow Executions'} noPadding>
          <DataTable
            columns={[
              {
                key: 'wf',
                header: 'Workflow Run ID',
                render: (w) => <span className="font-mono text-xs text-[var(--text-primary)]">{w.workflowRunId}</span>,
              },
              {
                key: 'counts',
                header: lang === 'it' ? 'Job Completati' : 'Job Progress',
                render: (w) => (
                  <span className="font-mono text-xs tabular-nums">
                    <span className="text-emerald-700 dark:text-emerald-400">{w.succeeded} OK</span>
                    {' · '}
                    <span className={w.failed > 0 ? 'text-rose-700 dark:text-rose-400' : 'text-[var(--text-muted)]'}>
                      {w.failed} FAIL
                    </span>
                    {w.running > 0 && (
                      <>
                        {' · '}
                        <span className="text-[var(--accent-primary)]">{w.running} RUN</span>
                      </>
                    )}
                    {' / '}
                    {w.totalRuns}
                  </span>
                ),
              },
              {
                key: 'started',
                header: lang === 'it' ? 'Avviato' : 'Started',
                align: 'right',
                render: (w) => (
                  <span className="font-mono text-xs tabular-nums">{formatDateTime(w.startedAt, lang)}</span>
                ),
              },
              {
                key: 'xcom',
                header: 'XCom',
                align: 'right',
                render: (w) => (
                  <button
                    type="button"
                    onClick={() => void handleInspectWorkflowXcom(w.workflowRunId)}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-xs rounded border cursor-pointer ${
                      selectedWorkflowId === w.workflowRunId
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)] font-medium'
                        : 'border-[var(--border-default)] hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <Layers className="w-3 h-3" />
                    {lang === 'it' ? 'Artefatti' : 'Artifacts'}
                  </button>
                ),
              },
            ]}
            rows={graph?.recentWorkflows ?? []}
            rowKey={(w) => w.workflowRunId}
            emptyMessage="—"
          />
        </SectionCard>
      )}

      {selectedWorkflowId && (
        <SectionCard
          title={
            lang === 'it'
              ? `Artefatti Tipizzati Workflow (XCom) · ${selectedWorkflowId}`
              : `Typed Workflow Artifacts (XCom) · ${selectedWorkflowId}`
          }
          description={
            lang === 'it'
              ? 'Valori emessi tramite ::cf-output / ::cf-xcom o connettori nativi e propagati ai nodi downstream come CRONFORGE_XCOM_*.'
              : 'Typed outputs emitted via ::cf-output / ::cf-xcom or native connectors and injected into downstream nodes as CRONFORGE_XCOM_*.'
          }
          headerRight={
            <button
              type="button"
              onClick={() => {
                setSelectedWorkflowId(null);
                setWorkflowXcom([]);
              }}
              className="px-2.5 py-1 text-xs rounded border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              {lang === 'it' ? 'Chiudi' : 'Close'}
            </button>
          }
          noPadding
        >
          <DataTable
            columns={[
              {
                key: 'key',
                header: 'Key / Type',
                render: (item) => (
                  <div className="font-mono text-xs">
                    <span className="font-semibold text-[var(--text-primary)]">{item.key}</span>
                    <span className="ml-2 text-[10px] text-[var(--text-muted)]">{item.valueType}</span>
                    {item.redacted && (
                      <span className="ml-2 text-[10px] text-amber-700 dark:text-amber-400">REDACTED</span>
                    )}
                  </div>
                ),
              },
              {
                key: 'producer',
                header: lang === 'it' ? 'Nodo Produttore' : 'Producer Node',
                render: (item) => (
                  <div className="text-xs">
                    <div className="text-[var(--text-primary)]">{item.jobName ?? item.jobId}</div>
                    <div className="font-mono text-[10px] text-[var(--text-muted)]">{item.runId}</div>
                  </div>
                ),
              },
              {
                key: 'value',
                header: lang === 'it' ? 'Valore' : 'Value',
                render: (item) => (
                  <code className="font-mono text-[11px] text-[var(--text-secondary)] break-all">
                    {typeof item.value === 'string' ? item.value : JSON.stringify(item.value)}
                  </code>
                ),
              },
              {
                key: 'ts',
                header: lang === 'it' ? 'Emesso' : 'Emitted',
                align: 'right',
                render: (item) => (
                  <span className="font-mono text-xs tabular-nums">{formatDateTime(item.createdAt, lang)}</span>
                ),
              },
            ]}
            rows={workflowXcom}
            rowKey={(item) => item.id}
            loading={loadingXcom}
            emptyMessage={
              lang === 'it'
                ? 'Nessun artefatto XCom registrato per questo workflow.'
                : 'No XCom artifacts recorded for this workflow run.'
            }
          />
        </SectionCard>
      )}
    </div>
  );
}
