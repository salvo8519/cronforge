import { useEffect, useMemo, useState } from 'react';
import { CornerDownLeft, Play, Search } from 'lucide-react';
import type { JobItem, NavPageId } from '../../types';

export interface CommandPaletteAction {
  id: string;
  group: string;
  label: string;
  meta?: string;
  onExecute: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  navItems: Array<{ id: NavPageId; label: string; group: string }>;
  jobs: JobItem[];
  onNavigate: (page: NavPageId) => void;
  onRunJob: (job: JobItem) => void;
  placeholder: string;
}

export function CommandPalette({
  open,
  onClose,
  navItems,
  jobs,
  onNavigate,
  onRunJob,
  placeholder,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const actions = useMemo<CommandPaletteAction[]>(() => {
    const list: CommandPaletteAction[] = [];
    for (const nav of navItems) {
      list.push({
        id: `nav:${nav.id}`,
        group: nav.group,
        label: nav.label,
        onExecute: () => {
          onNavigate(nav.id);
          onClose();
        },
      });
    }
    for (const job of jobs) {
      list.push({
        id: `run:${job.id}`,
        group: 'Run Job',
        label: job.name,
        meta: `${job.runtime} · ${job.cronExpression}`,
        onExecute: () => {
          onRunJob(job);
          onClose();
        },
      });
    }
    const q = query.trim().toLowerCase();
    if (!q) return list.slice(0, 14);
    return list
      .filter((a) => a.label.toLowerCase().includes(q) || (a.meta && a.meta.toLowerCase().includes(q)))
      .slice(0, 14);
  }, [navItems, jobs, query, onNavigate, onRunJob, onClose]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(actions.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter' && actions[selectedIndex]) {
        e.preventDefault();
        actions[selectedIndex].onExecute();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, actions, selectedIndex, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4">
      <div className="fixed inset-0 bg-black/50" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-xl rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--border-divider)]">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <kbd className="font-mono text-[11px] text-[var(--text-muted)] px-1.5 py-0.5 border border-[var(--border-default)] rounded">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto cf-scroll py-1.5">
          {actions.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">No matching commands</div>
          ) : (
            actions.map((action, idx) => (
              <button
                key={action.id}
                type="button"
                onClick={action.onExecute}
                onMouseEnter={() => setSelectedIndex(idx)}
                className={`w-full px-4 py-2 flex items-center justify-between gap-3 text-left text-xs cursor-pointer transition-colors ${
                  idx === selectedIndex
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {action.id.startsWith('run:') && <Play className="w-3.5 h-3.5 shrink-0" />}
                  <span className="font-medium truncate">{action.label}</span>
                  {action.meta && (
                    <span className="font-mono text-[11px] text-[var(--text-muted)] truncate">
                      {action.meta}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0 text-[11px] text-[var(--text-muted)]">
                  <span>{action.group}</span>
                  {idx === selectedIndex && <CornerDownLeft className="w-3 h-3" />}
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
