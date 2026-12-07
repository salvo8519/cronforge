import { RefreshCw } from 'lucide-react';
import type { BackupItem } from '../../types';
import { RetentionPolicyPanel } from '../governance/RetentionPolicyPanel';
import { DataTable, type DataTableColumn } from '../ui/DataTable';
import { SectionCard } from '../ui/PageHeader';
import { formatDateTime } from '../ui/StatusText';

export interface OidcConfigState {
  enabled: boolean;
  issuerUrl: string;
  clientId: string;
  jwksUri: string;
  pkceEnforced: boolean;
  roleClaim: string;
}

export interface KmsKeyRow {
  version: number;
  status: string;
  createdAt: string;
  rotatedAt: string | null;
}

export function OidcTabPanel({
  oidc,
  canWrite,
  saveLabel,
  lang,
  onChange,
  onSave,
}: {
  oidc: OidcConfigState;
  canWrite: boolean;
  saveLabel: string;
  lang: 'it' | 'en';
  onChange: (next: OidcConfigState) => void;
  onSave: () => void;
}) {
  return (
    <SectionCard
      title={lang === 'it' ? 'Configurazione OpenID Connect (PKCE + JWKS)' : 'OpenID Connect Configuration (PKCE + JWKS)'}
    >
      <div className="space-y-4 max-w-2xl">
        <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
          <input
            type="checkbox"
            checked={oidc.enabled}
            onChange={(e) => onChange({ ...oidc, enabled: e.target.checked })}
            className="accent-[var(--accent-primary)]"
          />
          {lang === 'it' ? 'Abilita provider SSO / OIDC' : 'Enable SSO / OIDC provider'}
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs text-[var(--text-secondary)] mb-1">
              {lang === 'it' ? 'URL Issuer' : 'Issuer URL'}
            </label>
            <input
              type="url"
              value={oidc.issuerUrl}
              onChange={(e) => onChange({ ...oidc, issuerUrl: e.target.value })}
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
          <div>
            <label className="block text-xs text-[var(--text-secondary)] mb-1">Client ID</label>
            <input
              type="text"
              value={oidc.clientId}
              onChange={(e) => onChange({ ...oidc, clientId: e.target.value })}
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
            />
          </div>
        </div>
        <div>
          <label className="block text-xs text-[var(--text-secondary)] mb-1">
            {lang === 'it' ? 'URI endpoint JWKS' : 'JWKS Endpoint URI'}
          </label>
          <input
            type="url"
            value={oidc.jwksUri}
            onChange={(e) => onChange({ ...oidc, jwksUri: e.target.value })}
            className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
          />
        </div>
        <div className="flex items-center justify-between gap-3 pt-2 flex-wrap">
          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
            <input
              type="checkbox"
              checked={oidc.pkceEnforced}
              onChange={(e) => onChange({ ...oidc, pkceEnforced: e.target.checked })}
              className="accent-[var(--accent-primary)]"
            />
            {lang === 'it' ? 'Imponi verifica PKCE S256' : 'Enforce S256 PKCE Challenge'}
          </label>
          {canWrite && (
            <button
              type="button"
              onClick={onSave}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
            >
              {saveLabel}
            </button>
          )}
        </div>
      </div>
    </SectionCard>
  );
}

export function KmsTabPanel({
  kmsMode,
  kmsKeys,
  canWrite,
  rotating,
  rotateLabel,
  statusHeader,
  noDataLabel,
  lang,
  onRotate,
}: {
  kmsMode: string;
  kmsKeys: KmsKeyRow[];
  canWrite: boolean;
  rotating: boolean;
  rotateLabel: string;
  statusHeader: string;
  noDataLabel: string;
  lang: 'it' | 'en';
  onRotate: () => void;
}) {
  return (
    <SectionCard
      title={
        lang === 'it'
          ? 'Versionamento chiave master (HKDF-SHA256 + AES-256-GCM)'
          : 'KMS Master Key Versioning (HKDF-SHA256 + AES-256-GCM)'
      }
      description={lang === 'it' ? `Sorgente chiave master: ${kmsMode}` : `Master key source: ${kmsMode}`}
      headerRight={
        canWrite && (
          <button
            type="button"
            disabled={rotating}
            onClick={onRotate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
            {rotateLabel}
          </button>
        )
      }
      noPadding
    >
      <DataTable
        columns={[
          {
            key: 'v',
            header: lang === 'it' ? 'Versione' : 'Version',
            render: (k) => <span className="font-mono font-semibold">v{k.version}</span>,
          },
          {
            key: 's',
            header: statusHeader,
            render: (k) => (
              <span className={`text-xs font-medium ${k.status === 'ACTIVE' ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--text-muted)]'}`}>
                {k.status}
              </span>
            ),
          },
          {
            key: 'c',
            header: lang === 'it' ? 'Creata il' : 'Created At',
            render: (k) => <span className="font-mono text-xs tabular-nums">{formatDateTime(k.createdAt, lang)}</span>,
          },
          {
            key: 'r',
            header: lang === 'it' ? 'Ruotata il' : 'Rotated At',
            render: (k) => <span className="font-mono text-xs tabular-nums">{formatDateTime(k.rotatedAt, lang)}</span>,
          },
        ]}
        rows={kmsKeys}
        rowKey={(k) => String(k.version)}
        emptyMessage={noDataLabel}
      />
    </SectionCard>
  );
}

export function BackupsTabPanel({
  backups,
  backupCols,
  backupLabel,
  canWrite,
  createBackupLabel,
  noDataLabel,
  lang,
  onBackupLabelChange,
  onCreateBackup,
  onInspectBackup,
}: {
  backups: BackupItem[];
  backupCols: DataTableColumn<BackupItem>[];
  backupLabel: string;
  canWrite: boolean;
  createBackupLabel: string;
  noDataLabel: string;
  lang: 'it' | 'en';
  onBackupLabelChange: (label: string) => void;
  onCreateBackup: () => void;
  onInspectBackup?: (backup: BackupItem) => void;
}) {
  return (
    <div className="space-y-5">
      <SectionCard
        title={
          lang === 'it'
            ? 'Snapshot cifrati (AES-256-GCM + Checksum SHA-256)'
            : 'Encrypted Snapshots (AES-256-GCM + SHA-256 Checksum)'
        }
        headerRight={
          canWrite && (
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="text"
                value={backupLabel}
                onChange={(e) => onBackupLabelChange(e.target.value)}
                placeholder={lang === 'it' ? 'Snapshot pre-rilascio' : 'Pre-release snapshot'}
                className="px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] w-48"
              />
              <button
                type="button"
                onClick={onCreateBackup}
                className="px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
              >
                {createBackupLabel}
              </button>
            </div>
          )
        }
        noPadding
      >
        <DataTable
          columns={backupCols}
          rows={backups}
          rowKey={(b) => b.id}
          emptyMessage={noDataLabel}
          onRowClick={onInspectBackup}
        />
      </SectionCard>

      <RetentionPolicyPanel canWrite={canWrite} lang={lang} />
    </div>
  );
}
