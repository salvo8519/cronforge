import React, { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, PackageCheck, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import type {
  AgentMtlsMode,
  AgentMtlsPolicyConfig,
  AgentReleaseManifestItem,
  AgentSigningKeyInfo,
} from '../../types';
import { DataTable, type DataTableColumn } from '../ui/DataTable';
import { SectionCard } from '../ui/PageHeader';
import { ConfirmModal } from '../ui/RightDrawer';
import { formatDateTime } from '../ui/StatusText';
import { useToast } from '../ui/ToastContext';

export function FleetReleasesPanel({ canWrite, lang }: { canWrite: boolean; lang: 'it' | 'en' }) {
  const { pushToast } = useToast();
  const [manifests, setManifests] = useState<AgentReleaseManifestItem[]>([]);
  const [signingKey, setSigningKey] = useState<AgentSigningKeyInfo | null>(null);
  const [mtlsPolicy, setMtlsPolicy] = useState<AgentMtlsPolicyConfig | null>(null);
  const [fingerprintsText, setFingerprintsText] = useState('');
  const [confirmRotateKey, setConfirmRotateKey] = useState(false);
  const [savingMtls, setSavingMtls] = useState(false);
  const [version, setVersion] = useState(__CRONFORGE_VERSION__);
  const [platform, setPlatform] = useState<'windows' | 'macos' | 'linux' | 'all'>('linux');
  const [arch, setArch] = useState<'x64' | 'arm64' | 'all'>('x64');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [sha256, setSha256] = useState('');
  const [notes, setNotes] = useState('');
  const [mandatory, setMandatory] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [list, keyInfo, mtls] = await Promise.all([
        apiRequest<AgentReleaseManifestItem[]>('/api/v1/security/agent-releases'),
        apiRequest<AgentSigningKeyInfo>('/api/v1/security/agent-signing-key'),
        apiRequest<AgentMtlsPolicyConfig>('/api/v1/security/agent-mtls'),
      ]);
      setManifests(list);
      setSigningKey(keyInfo);
      setMtlsPolicy(mtls);
      setFingerprintsText((mtls.allowedFingerprints ?? []).join('\n'));
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to load fleet release security settings');
    }
  }, [pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/v1/security/agent-releases', {
        method: 'POST',
        body: { version, platform, arch, downloadUrl, sha256, notes, mandatory },
      });
      pushToast(
        'success',
        lang === 'it' ? `Manifest firmato Ed25519 v${version} pubblicato` : `Ed25519 signed manifest v${version} published`
      );
      setDownloadUrl('');
      setSha256('');
      setNotes('');
      await loadAll();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to publish release manifest');
    }
  };

  const handleRotateKey = async () => {
    setConfirmRotateKey(false);
    try {
      const rotated = await apiRequest<AgentSigningKeyInfo>('/api/v1/security/agent-signing-key/rotate', {
        method: 'POST',
      });
      setSigningKey(rotated);
      pushToast(
        'success',
        lang === 'it'
          ? `Nuova coppia Ed25519 attiva (keyId: ${rotated.publicKeyId})`
          : `New Ed25519 signing key active (keyId: ${rotated.publicKeyId})`
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Ed25519 key rotation failed');
    }
  };

  const handleSaveMtls = async () => {
    if (!mtlsPolicy) return;
    setSavingMtls(true);
    try {
      const allowedFingerprints = fingerprintsText
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await apiRequest<AgentMtlsPolicyConfig>('/api/v1/security/agent-mtls', {
        method: 'PUT',
        body: {
          mode: mtlsPolicy.mode,
          trustProxyHeader: mtlsPolicy.trustProxyHeader,
          proxyCertHeader: mtlsPolicy.proxyCertHeader,
          allowedFingerprints,
        },
      });
      setMtlsPolicy(updated);
      setFingerprintsText(updated.allowedFingerprints.join('\n'));
      pushToast('success', lang === 'it' ? 'Policy mTLS Agent aggiornata' : 'Agent mTLS policy updated');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to save mTLS policy');
    } finally {
      setSavingMtls(false);
    }
  };

  const cols: DataTableColumn<AgentReleaseManifestItem>[] = [
    {
      key: 'ver',
      header: 'Version / Target',
      render: (m) => (
        <div className="font-mono text-xs">
          <div className="font-semibold text-[var(--text-primary)]">
            v{m.version} {m.mandatory ? '(MANDATORY)' : ''}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            {m.platform}/{m.arch}
          </div>
        </div>
      ),
    },
    {
      key: 'sha',
      header: 'SHA-256 / Ed25519 Signature',
      render: (m) => (
        <div className="font-mono text-[11px] text-[var(--text-secondary)]">
          <div>sha256: {m.sha256.slice(0, 20)}…</div>
          {m.ed25519Signature ? (
            <div className="text-emerald-700 dark:text-emerald-400">
              ed25519 ({m.publicKeyId ?? 'key'}): {m.ed25519Signature.slice(0, 20)}…
            </div>
          ) : (
            <div className="text-[var(--text-muted)]">hmac: {m.signatureHex.slice(0, 20)}…</div>
          )}
        </div>
      ),
    },
    {
      key: 'url',
      header: 'Package URL',
      render: (m) => <span className="font-mono text-[11px] text-[var(--text-secondary)] break-all">{m.downloadUrl}</span>,
    },
    {
      key: 'created',
      header: 'Published',
      align: 'right',
      render: (m) => <span className="font-mono text-xs tabular-nums">{formatDateTime(m.createdAt, lang)}</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <SectionCard
        title={lang === 'it' ? 'Release Firmate Flotta Agent (Ed25519 Asimmetrica + Rollback)' : 'Signed Agent Fleet Releases (Asymmetric Ed25519 + Rollback)'}
        description={
          lang === 'it'
            ? 'Ogni manifest è firmato con chiave asimmetrica Ed25519 + SHA-256. Gli Agent verificano offline la firma con la chiave pubblica pinned prima del download.'
            : 'Every release manifest is signed with an asymmetric Ed25519 key + SHA-256 digest. Agents verify signatures offline against the pinned public key before downloading.'
        }
        headerRight={
          canWrite && signingKey && signingKey.source !== 'env' && (
            <button
              type="button"
              onClick={() => setConfirmRotateKey(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" />
              {lang === 'it' ? 'Ruota Chiave Ed25519' : 'Rotate Ed25519 Key'}
            </button>
          )
        }
      >
        {signingKey && (
          <div className="mb-4 p-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">{signingKey.algorithm}</span> · keyId:{' '}
                <span className="text-[var(--text-primary)]">{signingKey.publicKeyId}</span> · source: {signingKey.source}
              </div>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(signingKey.publicKeyPem);
                  pushToast('success', lang === 'it' ? 'Chiave pubblica Ed25519 copiata' : 'Ed25519 public key copied');
                }}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded border border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--accent-primary)] cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                {lang === 'it' ? 'Copia Public Key PEM' : 'Copy Public Key PEM'}
              </button>
            </div>
            <pre className="font-mono text-[10px] leading-snug text-[var(--text-muted)] overflow-x-auto select-all">
              {signingKey.publicKeyPem.trim()}
            </pre>
          </div>
        )}

        {canWrite && (
          <form onSubmit={handlePublish} className="space-y-3 pb-4 mb-4 border-b border-[var(--border-divider)]">
            <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 text-xs">
              <input
                type="text"
                required
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder={__CRONFORGE_VERSION__}
                className="px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              />
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value as 'windows' | 'macos' | 'linux' | 'all')}
                className="px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              >
                <option value="linux">linux</option>
                <option value="macos">macos</option>
                <option value="windows">windows</option>
                <option value="all">all</option>
              </select>
              <select
                value={arch}
                onChange={(e) => setArch(e.target.value as 'x64' | 'arm64' | 'all')}
                className="px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              >
                <option value="x64">x64</option>
                <option value="arm64">arm64</option>
                <option value="all">all</option>
              </select>
              <input
                type="url"
                required
                value={downloadUrl}
                onChange={(e) => setDownloadUrl(e.target.value)}
                placeholder={`https://releases.example.com/cronforge-agent-${__CRONFORGE_VERSION__}.tar.gz`}
                className="sm:col-span-3 px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 text-xs items-center">
              <input
                type="text"
                required
                value={sha256}
                onChange={(e) => setSha256(e.target.value)}
                placeholder="SHA-256 hex digest (64 hex chars)"
                className="sm:col-span-3 px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              />
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={lang === 'it' ? 'Note rilascio...' : 'Release notes...'}
                className="sm:col-span-2 px-2.5 py-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer whitespace-nowrap"
              >
                <PackageCheck className="w-3.5 h-3.5" />
                {lang === 'it' ? 'Firma & Pubblica' : 'Sign & Publish'}
              </button>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={mandatory}
                onChange={(e) => setMandatory(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              {lang === 'it' ? 'Aggiornamento obbligatorio per la flotta' : 'Mandatory fleet rollout'}
            </label>
          </form>
        )}

        <DataTable
          columns={cols}
          rows={manifests}
          rowKey={(m) => m.id}
          emptyMessage={
            lang === 'it'
              ? 'Nessun manifest di rilascio firmato pubblicato.'
              : 'No signed agent release manifests published yet.'
          }
        />
      </SectionCard>

      {mtlsPolicy && (
        <SectionCard
          title={lang === 'it' ? 'Autenticazione Mutual TLS (mTLS) Flotta Agent' : 'Agent Fleet Mutual TLS (mTLS) Policy'}
          description={
            lang === 'it'
              ? 'Affianca al Bearer Token la verifica del certificato client X.509 (fingerprint SHA-256) via TLS nativo o header reverse proxy fidato.'
              : 'Enforce X.509 client certificate SHA-256 fingerprint verification alongside Agent Bearer tokens via native TLS socket or trusted reverse proxy header.'
          }
        >
          <div className="space-y-4 max-w-3xl text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[var(--text-secondary)] mb-1">mTLS Enforcement Mode</label>
                <select
                  value={mtlsPolicy.mode}
                  onChange={(e) => setMtlsPolicy({ ...mtlsPolicy, mode: e.target.value as AgentMtlsMode })}
                  className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                >
                  <option value="off">off (Bearer token only)</option>
                  <option value="optional">optional (verify when presented)</option>
                  <option value="required">required (strict mTLS)</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[var(--text-secondary)] mb-1">Trusted Proxy Cert Fingerprint Header</label>
                <input
                  type="text"
                  value={mtlsPolicy.proxyCertHeader}
                  onChange={(e) => setMtlsPolicy({ ...mtlsPolicy, proxyCertHeader: e.target.value })}
                  placeholder="x-ssl-client-cert-sha256"
                  className="w-full px-2.5 py-1.5 font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={mtlsPolicy.trustProxyHeader}
                onChange={(e) => setMtlsPolicy({ ...mtlsPolicy, trustProxyHeader: e.target.checked })}
                className="accent-[var(--accent-primary)]"
              />
              {lang === 'it'
                ? 'Accetta fingerprint certificato da reverse proxy TLS-terminating (NGINX / Envoy / Traefik)'
                : 'Accept client cert fingerprint from TLS-terminating reverse proxy (NGINX / Envoy / Traefik)'}
            </label>

            <div>
              <label className="block text-[var(--text-secondary)] mb-1">
                {lang === 'it'
                  ? 'Allowlist Fingerprint SHA-256 (uno per riga, 64 caratteri hex)'
                  : 'Allowed SHA-256 Certificate Fingerprints (one per line, 64 hex chars)'}
              </label>
              <textarea
                rows={3}
                value={fingerprintsText}
                onChange={(e) => setFingerprintsText(e.target.value)}
                placeholder="a1b2c3... (optional fleet allowlist)"
                className="w-full px-2.5 py-1.5 font-mono text-[11px] rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)]"
              />
            </div>

            {canWrite && (
              <button
                type="button"
                disabled={savingMtls}
                onClick={() => void handleSaveMtls()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {lang === 'it' ? 'Salva Policy mTLS' : 'Save mTLS Policy'}
              </button>
            )}
          </div>
        </SectionCard>
      )}

      <ConfirmModal
        open={confirmRotateKey}
        title={lang === 'it' ? 'Ruota Chiave Asimmetrica Ed25519' : 'Rotate Ed25519 Signing Key'}
        description={
          lang === 'it'
            ? 'Generare una nuova coppia Ed25519 nel KMS? I nuovi manifest saranno firmati con la nuova chiave e la chiave pubblica aggiornata verrà distribuita agli Agent via heartbeat.'
            : 'Generate a new Ed25519 keypair in KMS? Future manifests will be signed with the new key and the updated public key will be advertised to agents on heartbeat.'
        }
        confirmLabel={lang === 'it' ? 'Ruota Chiave' : 'Rotate Key'}
        cancelLabel={lang === 'it' ? 'Annulla' : 'Cancel'}
        danger
        onConfirm={() => void handleRotateKey()}
        onCancel={() => setConfirmRotateKey(false)}
      />
    </div>
  );
}
