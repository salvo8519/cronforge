import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : 'Unexpected interface error',
    };
  }

  override componentDidCatch(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error ?? '');
    const isStaleChunkMismatch =
      message.includes("reading 'useState'") ||
      message.includes("reading 'useEffect'") ||
      message.includes('Failed to fetch dynamically imported module') ||
      message.includes('Importing a module script failed');

    if (isStaleChunkMismatch && typeof window !== 'undefined') {
      const key = 'cronforge_chunk_reload_ts';
      const last = Number(window.sessionStorage.getItem(key) || '0');
      if (Date.now() - last > 10_000) {
        window.sessionStorage.setItem(key, String(Date.now()));
        window.location.reload();
        return;
      }
    }

    if (import.meta.env.DEV) {
      console.error('[CronForge ErrorBoundary]', error);
    }
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  override render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)] p-6">
          <div className="max-w-md w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 space-y-4 shadow-sm">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h1 className="font-display text-base font-semibold text-[var(--text-primary)]">
                  Errore imprevisto nell&apos;interfaccia
                </h1>
                <p className="mt-1 text-xs text-[var(--text-secondary)] leading-relaxed">
                  Si è verificato un problema durante il rendering di questa vista. I dati sul server sono al sicuro.
                </p>
              </div>
            </div>

            {this.state.errorMessage && (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[11px] text-[var(--text-muted)] break-words">
                {this.state.errorMessage}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={this.handleReset}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Riprova vista
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-white text-xs font-medium hover:opacity-90 cursor-pointer"
              >
                Ricarica console
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
