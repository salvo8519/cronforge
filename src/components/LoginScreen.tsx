import React, { useState } from 'react';
import { Eye, EyeOff, Lock, Moon, Sun, User } from 'lucide-react';
import { apiRequest, setAuthTokens } from '../lib/api';
import { useI18n } from '../i18n/translations';
import type { AuthUser } from '../types';
import { BrandLogo } from './ui/BrandLogo';
import { useTheme } from './ui/ThemeContext';

interface LoginScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

function LoginArchitecturalBackdrop() {
  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden select-none" aria-hidden="true">
      {/* Subtle architectural radial depth */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 68% 52% at 50% 18%, var(--accent-soft), transparent 70%)',
        }}
      />

      {/* Clean static 48px architectural hairline grid with radial edge fade */}
      <svg
        className="absolute inset-0 w-full h-full text-slate-400/30 dark:text-slate-600/30"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <pattern id="cf-arch-grid" width="48" height="48" patternUnits="userSpaceOnUse">
            <path
              d="M 48 0 L 0 0 0 48"
              fill="none"
              stroke="currentColor"
              strokeWidth="0.6"
              strokeOpacity="0.38"
            />
            <circle cx="0" cy="0" r="1" fill="currentColor" fillOpacity="0.45" />
          </pattern>

          <radialGradient id="cf-edge-fade" cx="50%" cy="44%" r="60%">
            <stop offset="0%" stopColor="white" stopOpacity="0.9" />
            <stop offset="68%" stopColor="white" stopOpacity="0.4" />
            <stop offset="100%" stopColor="white" stopOpacity="0" />
          </radialGradient>

          <mask id="cf-grid-mask">
            <rect width="1440" height="900" fill="url(#cf-edge-fade)" />
          </mask>
        </defs>

        <rect width="1440" height="900" fill="url(#cf-arch-grid)" mask="url(#cf-grid-mask)" />
      </svg>
    </div>
  );
}

export function LoginScreen({ onAuthenticated }: LoginScreenProps) {
  const { t, lang, setLang } = useI18n();
  const { resolved, setMode } = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiRequest<{ user: AuthUser; csrfToken: string; sessionToken: string }>(
        '/api/v1/auth/login',
        { method: 'POST', body: { email, password } }
      );
      setAuthTokens(data.sessionToken, data.csrfToken);
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.login.invalidCreds);
    } finally {
      setLoading(false);
    }
  };

  const handleDemoLogin = async (role: 'platform_admin' | 'job_operator' | 'auditor') => {
    setError(null);
    setLoading(true);
    try {
      const data = await apiRequest<{ user: AuthUser; csrfToken: string; sessionToken: string }>(
        '/api/v1/auth/demo-login',
        { method: 'POST', body: { role } }
      );
      setAuthTokens(data.sessionToken, data.csrfToken);
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login unavailable');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen bg-[var(--bg-canvas)] flex flex-col justify-between p-5 sm:p-6 overflow-hidden">
      <LoginArchitecturalBackdrop />

      {/* Minimal unobtrusive top-right controls */}
      <div className="relative z-10 flex items-center justify-end gap-2">
        <div className="inline-flex rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)]/80 backdrop-blur-xs p-0.5">
          <button
            type="button"
            onClick={() => setLang('it')}
            className={`px-2 py-1 text-[11px] font-semibold rounded cursor-pointer transition-colors ${
              lang === 'it'
                ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            IT
          </button>
          <button
            type="button"
            onClick={() => setLang('en')}
            className={`px-2 py-1 text-[11px] font-semibold rounded cursor-pointer transition-colors ${
              lang === 'en'
                ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            EN
          </button>
        </div>
        <button
          type="button"
          onClick={() => setMode(resolved === 'dark' ? 'light' : 'dark')}
          aria-label="Toggle theme"
          className="p-2 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]/80 transition-colors cursor-pointer"
        >
          {resolved === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>

      {/* Centered Enterprise Login Lockup + Card + Compact Demo Row */}
      <div className="relative z-10 w-full max-w-[400px] mx-auto my-auto py-6">
        <div className="flex justify-center mb-7">
          <BrandLogo variant="lockup" />
        </div>

        <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]/95 backdrop-blur-sm p-6 sm:p-7 shadow-sm dark:shadow-[0_12px_36px_rgba(0,0,0,0.35)]">
          <h1 className="font-display text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            {t.login.signIn}
          </h1>

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                {lang === 'it' ? 'Username o email' : 'Username or email'}
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={lang === 'it' ? 'nome@azienda.it' : 'name@company.com'}
                  className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)]/70 text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-primary)] transition-colors"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                {t.login.password}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-9 pr-10 py-2.5 text-sm rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)]/70 text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-primary)] transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div className="text-xs text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 text-sm font-semibold rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white transition-colors cursor-pointer disabled:opacity-50"
            >
              {loading ? t.common.loading : t.login.signIn}
            </button>
          </form>
        </div>

        {/* Sleek external Demo Access bar */}
        <div className="mt-6">
          <div className="flex items-center gap-3 mb-3.5">
            <div className="h-px flex-1 bg-[var(--border-default)]/80" />
            <span className="text-[11px] font-medium tracking-wider uppercase text-[var(--text-muted)] whitespace-nowrap">
              {lang === 'it' ? 'Accesso Demo' : 'Demo Access'}
            </span>
            <div className="h-px flex-1 bg-[var(--border-default)]/80" />
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => handleDemoLogin('platform_admin')}
              className="py-2.5 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]/85 backdrop-blur-xs hover:border-[var(--accent-primary)] hover:bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-primary)] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              Admin
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => handleDemoLogin('job_operator')}
              className="py-2.5 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]/85 backdrop-blur-xs hover:border-[var(--accent-primary)] hover:bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-primary)] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              {lang === 'it' ? 'Operatore' : 'Operator'}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => handleDemoLogin('auditor')}
              className="py-2.5 px-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]/85 backdrop-blur-xs hover:border-[var(--accent-primary)] hover:bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-primary)] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              Auditor
            </button>
          </div>
        </div>
      </div>

      {/* Quiet spacer to keep vertical balance */}
      <div className="h-4" aria-hidden="true" />
    </div>
  );
}
