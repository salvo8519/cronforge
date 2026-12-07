import { useState } from 'react';
import { Check, Copy, Download, ExternalLink, Laptop, Monitor, Package, Server, Terminal } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { DistributionConfig, EnrollmentTokenItem } from '../types';
import { BrandMark } from './BrandMark';
import { SectionCard } from './ui/PageHeader';
import { useToast } from './ui/ToastContext';

interface DistributionPanelProps {
  config: DistributionConfig;
  canWrite: boolean;
  lang: 'it' | 'en';
  serverOrigin: string;
  onConfigSaved: (next: DistributionConfig) => void;
}

export function DistributionPanel({
  config,
  canWrite,
  lang,
  serverOrigin,
  onConfigSaved,
}: DistributionPanelProps) {
  const { pushToast } = useToast();
  const [draft, setDraft] = useState<DistributionConfig>(config);
  const [saving, setSaving] = useState(false);

  // Interactive Installer Wizard Pre-Configurator state
  const [wizardMode, setWizardMode] = useState<'full' | 'agent' | 'control-plane'>(config.defaultInstallMode || 'full');
  const [wizardDesktopIcon, setWizardDesktopIcon] = useState(true);
  const [wizardProgramsIcon, setWizardProgramsIcon] = useState(true);
  const [wizardService, setWizardService] = useState(true);
  const [wizardPort, setWizardPort] = useState(config.defaultControlPlanePort || 3000);
  const [wizardAgentName, setWizardAgentName] = useState('win-office-01');
  const [wizardAgentTags, setWizardAgentTags] = useState('on-prem, windows');
  const [wizardToken, setWizardToken] = useState<string | null>(null);
  const [issuingToken, setIssuingToken] = useState(false);

  const safeRepo = draft.githubRepo.replace(/[^a-zA-Z0-9._/-]/g, '');
  const safeTag = encodeURIComponent(draft.releaseTag.trim());
  const releaseBase = `https://github.com/${safeRepo}/releases/download/${safeTag}`;

  const installers = [
    {
      id: 'win-x64',
      os: 'Windows 10/11 & Server (x64)',
      file: `CronForge-Setup-${draft.releaseTag}-x64.exe`,
      format: 'Inno Setup Wizard (.exe)',
      details:
        lang === 'it'
          ? 'Procedura guidata grafica, scelta Control Plane / Agent / Entrambi, icona .ico sul Desktop e Menu Start, Servizio Windows, zero prerequisiti.'
          : 'Guided graphical wizard, Control Plane / Agent / Both selection, .ico Desktop & Start Menu shortcuts, Windows Service, zero prerequisites.',
      icon: Monitor,
    },
    {
      id: 'mac-arm64',
      os: 'macOS Apple Silicon (M1 / M2 / M3 / M4)',
      file: `CronForge-${draft.releaseTag}-macos-arm64.pkg`,
      format: 'Native Apple Installer (.pkg · arm64)',
      details:
        lang === 'it'
          ? 'Installer guidato nativo, bundle /Applications/CronForge.app con icona Retina .icns, opzione collegamento Desktop e servizio launchd.'
          : 'Native guided installer, /Applications/CronForge.app bundle with Retina .icns icon, optional Desktop alias, and launchd service.',
      icon: Laptop,
    },
    {
      id: 'mac-x64',
      os: 'macOS Intel (x86_64)',
      file: `CronForge-${draft.releaseTag}-macos-x64.pkg`,
      format: 'Native Apple Installer (.pkg · x86_64)',
      details:
        lang === 'it'
          ? 'Build dedicata per Mac Intel con binario nativo cross-compilato, bundle /Applications/CronForge.app, icona .icns e servizio launchd.'
          : 'Dedicated Intel Mac build with cross-compiled native binary, /Applications/CronForge.app bundle, .icns icon, and launchd service.',
      icon: Laptop,
    },
    {
      id: 'linux-deb',
      os: 'Linux (Ubuntu / Debian x64) & Docker',
      file: `cronforge_${draft.releaseTag.replace(/^v/, '')}_amd64.deb`,
      format: 'Debian Package (.deb) + ghcr.io',
      details:
        lang === 'it'
          ? 'Runtime autonomo incluso, voce menu applicazioni (.desktop), unit systemd pronte e immagine container multi-arch su GitHub Container Registry.'
          : 'Self-contained runtime included, application menu (.desktop) entry, ready systemd units, and multi-arch image on GitHub Container Registry.',
      icon: Server,
    },
  ];

  const copyText = (val: string) => {
    void navigator.clipboard.writeText(val);
    pushToast('success', lang === 'it' ? 'Copiato negli appunti' : 'Copied to clipboard');
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const saved = await apiRequest<DistributionConfig>('/api/v1/security/distribution', {
        method: 'PUT',
        body: draft,
      });
      setDraft(saved);
      onConfigSaved(saved);
      pushToast('success', lang === 'it' ? 'Impostazioni di distribuzione salvate' : 'Distribution settings saved');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleIssueWizardToken = async () => {
    setIssuingToken(true);
    try {
      const res = await apiRequest<{ record: EnrollmentTokenItem; rawTokenOnce: string }>(
        '/api/v1/security/agents/enrollment-tokens',
        {
          method: 'POST',
          body: {
            name: wizardAgentName.trim() || 'wizard-agent',
            tags: wizardAgentTags
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            expiresHours: 24,
          },
        }
      );
      setWizardToken(res.rawTokenOnce);
      pushToast('success', lang === 'it' ? 'Token monouso pronto per il wizard' : 'One-time wizard token generated');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Token generation failed');
    } finally {
      setIssuingToken(false);
    }
  };

  const winTasks = [
    wizardDesktopIcon ? 'desktopicon' : null,
    wizardProgramsIcon ? 'startmenu' : null,
    wizardService ? 'winservice' : null,
  ]
    .filter(Boolean)
    .join(',');

  const winSilentCmd =
    `CronForge-Setup-${draft.releaseTag}-x64.exe /TYPE=${wizardMode === 'full' ? 'full' : wizardMode === 'agent' ? 'agent' : 'controlplane'}` +
    (winTasks ? ` /TASKS="${winTasks}"` : '') +
    (wizardMode !== 'agent' ? ` /PORT=${wizardPort}` : '') +
    (wizardMode !== 'control-plane'
      ? ` /SERVER="${serverOrigin}" /TOKEN="${wizardToken || '<PASTE_ENROLL_TOKEN>'}" /AGENTNAME="${wizardAgentName}"`
      : '');

  const macInstallCmd =
    `sudo installer -pkg CronForge-${draft.releaseTag}-macos-arm64.pkg -target /` +
    (wizardMode !== 'control-plane'
      ? ` && /Applications/CronForge.app/Contents/Resources/start-agent.sh --server "${serverOrigin}" --enroll-token "${wizardToken || '<PASTE_ENROLL_TOKEN>'}" --name "${wizardAgentName}"`
      : '');

  return (
    <div className="space-y-5">
      {/* Brand Identity & GitHub Releases Configuration */}
      <SectionCard
        title={lang === 'it' ? 'Marchio Ufficiale & Pipeline GitHub Releases' : 'Official Brand Identity & GitHub Releases'}
        description={
          lang === 'it'
            ? 'Icona CronForge multipiattaforma (.ico Windows, .icns macOS, .svg/.png Web) e configurazione release automatiche su tag Git v*.'
            : 'Cross-platform CronForge icon (.ico Windows, .icns macOS, .svg/.png Web) and automated GitHub Releases on Git tags v*.'
        }
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-5 flex items-start gap-4 pb-4 lg:pb-0 lg:pr-5 border-b lg:border-b-0 lg:border-r border-[var(--border-divider)]">
            <BrandMark size="xl" />
            <div className="min-w-0 space-y-1.5">
              <div className="font-display text-base font-bold text-[var(--text-primary)]">
                Cron<span className="text-blue-700 dark:text-blue-400">Forge</span>
              </div>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                {lang === 'it'
                  ? 'Marchio incorporato nell’installer Windows (.ico + banner wizard), nel bundle macOS CronForge.app (.icns Retina) e nell’interfaccia web.'
                  : 'Brand mark embedded in Windows installer (.ico + wizard banners), macOS CronForge.app (.icns Retina), and web console.'}
              </p>
              <div className="font-mono text-[11px] text-[var(--text-muted)]">
                ICO 16–256px · ICNS 1024px · SVG · SHA256SUMS.txt
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  GitHub Repository (owner/repo)
                </label>
                <input
                  type="text"
                  value={draft.githubRepo}
                  onChange={(e) => setDraft({ ...draft, githubRepo: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Release Tag
                </label>
                <input
                  type="text"
                  value={draft.releaseTag}
                  onChange={(e) => setDraft({ ...draft, releaseTag: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Docker Image (ghcr.io)
                </label>
                <input
                  type="text"
                  value={draft.dockerImage}
                  onChange={(e) => setDraft({ ...draft, dockerImage: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                git tag {draft.releaseTag} && git push --tags
              </span>
              {canWrite && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="px-4 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {saving ? '...' : lang === 'it' ? 'Salva configurazione release' : 'Save release config'}
                </button>
              )}
            </div>
          </div>
        </div>
      </SectionCard>

      {/* Multi-OS Native Installers Catalog */}
      <SectionCard
        title={lang === 'it' ? 'Installer Nativi Zero-Prerequisiti (Nessun Node.js o Python richiesto)' : 'Zero-Prerequisite Native Installers (No Node.js or Python Required)'}
        description={
          lang === 'it'
            ? 'Ogni pacchetto include il runtime isolato, i connettori nativi (File/Zip, SFTP, Email SMTP) e il motore nativo rust-runner.'
            : 'Each package bundles the isolated runtime, native zero-Python connectors (Files/Zip, SFTP, SMTP Email), and native rust-runner.'
        }
        headerRight={
          <a
            href={`${releaseBase}/SHA256SUMS.txt`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono rounded border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--accent-primary)] hover:border-[var(--accent-primary)] whitespace-nowrap"
          >
            <Package className="w-3.5 h-3.5" />
            SHA256SUMS.txt
            <ExternalLink className="w-3 h-3" />
          </a>
        }
        noPadding
      >
        <div className="divide-y divide-[var(--border-divider)]">
          {installers.map((item) => {
            const Icon = item.icon;
            const downloadUrl = `${releaseBase}/${item.file}`;
            return (
              <div key={item.id} className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="w-9 h-9 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] flex items-center justify-center text-[var(--text-secondary)] shrink-0 mt-0.5">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--text-primary)]">{item.os}</div>
                    <div className="font-mono text-[11px] text-[var(--text-muted)] mt-0.5">
                      {item.format} · {item.file}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">{item.details}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => copyText(downloadUrl)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    URL
                  </button>
                  <a
                    href={downloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {lang === 'it' ? 'Scarica' : 'Download'}
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      </SectionCard>

      {/* Guided Installer Wizard Pre-Configurator */}
      <SectionCard
        title={lang === 'it' ? 'Pre-Configurazione Procedura Guidata (Wizard & Deploy Silenzioso)' : 'Guided Installer Wizard Pre-Configurator'}
        description={
          lang === 'it'
            ? 'Scegli i componenti e le scorciatoie (Desktop / cartella Programmi) da applicare durante il setup guidato o via rollout IT.'
            : 'Choose components and shortcuts (Desktop / Programs folder) for interactive setup or automated IT rollout.'
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              {
                id: 'full' as const,
                title: lang === 'it' ? 'Control Plane + Agent' : 'Control Plane + Agent',
                desc: lang === 'it' ? 'Console web locale + esecutore' : 'Local web console + runner',
              },
              {
                id: 'agent' as const,
                title: lang === 'it' ? 'Solo Remote Agent' : 'Remote Agent Only',
                desc: lang === 'it' ? 'Servizio leggero on-prem in background' : 'Lightweight background on-prem service',
              },
              {
                id: 'control-plane' as const,
                title: lang === 'it' ? 'Solo Control Plane' : 'Control Plane Only',
                desc: lang === 'it' ? 'Server centrale di orchestrazione' : 'Central orchestration server',
              },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setWizardMode(opt.id)}
                className={`text-left p-3 rounded-md border transition-colors cursor-pointer ${
                  wizardMode === opt.id
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-canvas)] hover:border-[var(--text-muted)]'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-primary)]">
                  <span>{opt.title}</span>
                  {wizardMode === opt.id && <Check className="w-3.5 h-3.5 text-[var(--accent-primary)]" />}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{opt.desc}</div>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-5 flex-wrap text-xs text-[var(--text-secondary)]">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={wizardDesktopIcon}
                onChange={(e) => setWizardDesktopIcon(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              <span>{lang === 'it' ? 'Crea icona CronForge sul Desktop' : 'Create CronForge Desktop icon'}</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={wizardProgramsIcon}
                onChange={(e) => setWizardProgramsIcon(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              <span>
                {lang === 'it'
                  ? 'Aggiungi nella cartella Programmi / Applicazioni'
                  : 'Add to Programs / Applications folder'}
              </span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={wizardService}
                onChange={(e) => setWizardService(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              <span>{lang === 'it' ? 'Avvia automaticamente come servizio di sistema' : 'Auto-start as system service'}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            {wizardMode !== 'agent' && (
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Control Plane Port
                </label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={wizardPort}
                  onChange={(e) => setWizardPort(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                />
              </div>
            )}
            {wizardMode !== 'control-plane' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    {lang === 'it' ? 'Nome Agent' : 'Agent Name'}
                  </label>
                  <input
                    type="text"
                    value={wizardAgentName}
                    onChange={(e) => setWizardAgentName(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Routing Tags
                  </label>
                  <input
                    type="text"
                    value={wizardAgentTags}
                    onChange={(e) => setWizardAgentTags(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
                  />
                </div>
                {canWrite && (
                  <div>
                    <button
                      type="button"
                      disabled={issuingToken}
                      onClick={() => void handleIssueWizardToken()}
                      className="w-full px-3 py-2 text-xs font-semibold rounded-md border border-[var(--accent-primary)] text-[var(--accent-primary)] hover:bg-[var(--accent-soft)] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      {issuingToken
                        ? '...'
                        : lang === 'it'
                          ? 'Genera Token Wizard'
                          : 'Generate Wizard Token'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="space-y-2.5 pt-1">
            <div>
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Terminal className="w-3 h-3" />
                  Windows Installer (Inno Setup pre-compilato)
                </span>
                <button
                  type="button"
                  onClick={() => copyText(winSilentCmd)}
                  className="inline-flex items-center gap-1 text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  {lang === 'it' ? 'Copia comando' : 'Copy command'}
                </button>
              </div>
              <pre className="p-2.5 rounded-md border border-[#293545] bg-[#0f141a] text-[#e2e8f0] font-mono text-[11px] overflow-x-auto">
                {winSilentCmd}
              </pre>
            </div>

            <div>
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Terminal className="w-3 h-3" />
                  macOS Installer (.pkg Apple Silicon / Intel)
                </span>
                <button
                  type="button"
                  onClick={() => copyText(macInstallCmd)}
                  className="inline-flex items-center gap-1 text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  {lang === 'it' ? 'Copia comando' : 'Copy command'}
                </button>
              </div>
              <pre className="p-2.5 rounded-md border border-[#293545] bg-[#0f141a] text-[#e2e8f0] font-mono text-[11px] overflow-x-auto">
                {macInstallCmd}
              </pre>
            </div>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
