import {
  getDefaultNativeConnectorJson,
  type NativeConnectorRuntime,
} from '../NativeConnectorForm';
import type { ContainerNetworkMode, IsolationMode, JobRuntime } from '../../types';
import { translations, type Language, type TemplateId } from '../../i18n/translations';

export interface OperationalTemplate {
  id: string;
  label: string;
  category: string;
  runtime: JobRuntime;
  cron: string;
  isolationMode: IsolationMode;
  networkMode: ContainerNetworkMode;
  recommendedImage: string;
  requiredSecrets: string[];
  body: string;
}

export type ScriptOnlyRuntime = 'bash' | 'python3' | 'node' | 'powershell';

export const DEFAULT_IMAGES: Record<ScriptOnlyRuntime, string> = {
  bash: 'alpine:3.20',
  python3: 'python:3.12-slim',
  node: 'node:22-slim',
  powershell: 'mcr.microsoft.com/powershell:lts-alpine-3.20',
};

export function isNativeRuntime(rt: JobRuntime): rt is NativeConnectorRuntime {
  return rt === 'native_files' || rt === 'native_sftp' || rt === 'native_email';
}

/** Messages printed by the template scripts; bash and PowerShell variables stay literal. */
interface TemplateScriptText {
  backupStart: string;
  backupDone: string;
  cleanupStart: string;
  cleanupDone: string;
  monitorCheck: string;
  monitorUsage: string;
  psStart: string;
  psSampleLog: string;
  psArchived: string;
}

const TEMPLATE_SCRIPT_TEXT: Record<Language, TemplateScriptText> = {
  it: {
    backupStart: '[Backup] Avvio archiviazione cartella: ${SOURCE_DIR}',
    backupDone: '[Backup] Completato con successo (copie mantenute: ${KEEP_COPIES}).',
    cleanupStart: '[Cleanup] Rimozione file .tmp e .log più vecchi di ${RETENTION_DAYS} giorni in ${TARGET_DIR}...',
    cleanupDone: '[Cleanup] Operazione completata.',
    monitorCheck: '[Monitor] Controllo risorse',
    monitorUsage: 'Occupazione disco: ${USAGE_PCT}% (soglia: ${DISK_WARN_PCT}%)',
    psStart: '[PowerShell] Avvio rotazione log Windows',
    psSampleLog: 'Log applicativo verificato il',
    psArchived: '[PowerShell] Archivio verificato',
  },
  en: {
    backupStart: '[Backup] Archiving folder: ${SOURCE_DIR}',
    backupDone: '[Backup] Completed successfully (copies kept: ${KEEP_COPIES}).',
    cleanupStart: '[Cleanup] Removing .tmp and .log files older than ${RETENTION_DAYS} days in ${TARGET_DIR}...',
    cleanupDone: '[Cleanup] Done.',
    monitorCheck: '[Monitor] Resource check',
    monitorUsage: 'Disk usage: ${USAGE_PCT}% (threshold: ${DISK_WARN_PCT}%)',
    psStart: '[PowerShell] Starting Windows log rotation',
    psSampleLog: 'Application log verified on',
    psArchived: '[PowerShell] Archive verified',
  },
};

type TemplateDef = Omit<OperationalTemplate, 'label' | 'category'> & { id: TemplateId };

const TEMPLATE_DEFS = (m: TemplateScriptText): TemplateDef[] => [
  {
    id: 'biz-backup-archive',
    runtime: 'bash',
    cron: '0 2 * * *',
    isolationMode: 'local',
    networkMode: 'none',
    recommendedImage: 'alpine:3.20',
    requiredSecrets: ['APP_ENV'],
    body: `#!/usr/bin/env bash
set -euo pipefail

SOURCE_DIR="\${EXPORT_DIR:-/tmp/cronforge-exports}"
ARCHIVE_DIR="\${SOURCE_DIR}/backups"
KEEP_COPIES="\${BACKUP_KEEP_COPIES:-7}"
STAMP=$(date -u +"%Y%m%d-%H%M%S")

mkdir -p "\${SOURCE_DIR}" "\${ARCHIVE_DIR}"
SNAPSHOT="\${ARCHIVE_DIR}/backup-\${STAMP}.tar.gz"

echo "${m.backupStart}"
tar --exclude='backups' -czf "\${SNAPSHOT}" -C "\${SOURCE_DIR}" .
sha256sum "\${SNAPSHOT}"
ls -1t "\${ARCHIVE_DIR}"/backup-*.tar.gz 2>/dev/null | tail -n +$((KEEP_COPIES + 1)) | xargs -r rm -f
echo "${m.backupDone}"`,
  },
  {
    id: 'biz-log-cleanup',
    runtime: 'bash',
    cron: '30 3 * * 0',
    isolationMode: 'local',
    networkMode: 'none',
    recommendedImage: 'alpine:3.20',
    requiredSecrets: [],
    body: `#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="\${CLEANUP_DIR:-/tmp/cronforge-exports}"
RETENTION_DAYS="\${RETENTION_DAYS:-14}"
mkdir -p "\${TARGET_DIR}"

echo "${m.cleanupStart}"
find "\${TARGET_DIR}" -maxdepth 2 -type f \\( -name "*.tmp" -o -name "*.log" \\) -mtime "+\${RETENTION_DAYS}" -print -delete
echo "${m.cleanupDone}"`,
  },
  {
    id: 'biz-health-monitor',
    runtime: 'bash',
    cron: '*/15 * * * *',
    isolationMode: 'local',
    networkMode: 'none',
    recommendedImage: 'alpine:3.20',
    requiredSecrets: ['APP_ENV'],
    body: `#!/usr/bin/env bash
set -euo pipefail

DISK_WARN_PCT="\${DISK_WARN_PCT:-85}"
echo "${m.monitorCheck} (\$(date -u +"%Y-%m-%dT%H:%M:%SZ"))"
df -h / | head -n 5
USAGE_PCT=$(df -P / | awk 'NR==2 {gsub("%",""); print $5}')
echo "${m.monitorUsage}"`,
  },
  {
    id: 'biz-data-quality',
    runtime: 'python3',
    cron: '0 7 * * 1-5',
    isolationMode: 'local',
    networkMode: 'none',
    recommendedImage: 'python:3.12-slim',
    requiredSecrets: [],
    body: `import csv, io, json, os, pathlib, datetime

export_dir = pathlib.Path(os.environ.get("EXPORT_DIR", "/tmp/cronforge-exports"))
input_file = export_dir / os.environ.get("INPUT_CSV", "incoming-orders.csv")

raw_csv = input_file.read_text(encoding="utf-8") if input_file.exists() else """record_id,customer_code,amount
DOC-1001,CUST-01,1250.00
DOC-1002,CUST-02,840.50"""

rows = list(csv.DictReader(io.StringIO(raw_csv)))
seen, anomalies, total = set(), [], 0.0
for i, r in enumerate(rows, start=1):
    rid = (r.get("record_id") or "").strip()
    if not rid or rid in seen:
        anomalies.append({"row": i, "issue": "missing_or_duplicate_id"})
    seen.add(rid)
    total += float(r.get("amount", 0))

print(json.dumps({
    "checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "records": len(rows),
    "total_amount": round(total, 2),
    "anomalies": anomalies,
}, indent=2))`,
  },
  {
    id: 'biz-api-erp-sync',
    runtime: 'node',
    cron: '*/30 * * * *',
    isolationMode: 'local',
    networkMode: 'bridge',
    recommendedImage: 'node:22-slim',
    requiredSecrets: ['APP_ENV', 'BACKUP_BUCKET_TOKEN'],
    body: `const targetUrl = process.env.TARGET_API_URL || '';
const token = process.env.BACKUP_BUCKET_TOKEN || '';
const ts = new Date().toISOString();

if (!targetUrl) {
  console.log(JSON.stringify({ mode: 'dry-validation', syncedAt: ts, status: 'READY' }, null, 2));
  process.exit(0);
}

const res = await fetch(targetUrl, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Idempotency-Key': 'sync-' + ts.slice(0, 16),
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  },
  body: JSON.stringify({ syncedAt: ts, source: 'cronforge' }),
});
if (!res.ok) process.exit(1);
console.log('[API Sync] HTTP', res.status);`,
  },
  {
    id: 'native-files-zip',
    runtime: 'native_files',
    cron: '0 2 * * *',
    isolationMode: 'local',
    networkMode: 'none',
    recommendedImage: '',
    requiredSecrets: [],
    body: getDefaultNativeConnectorJson('native_files', '/tmp/cronforge-exports'),
  },
  {
    id: 'native-sftp-sync',
    runtime: 'native_sftp',
    cron: '0 */2 * * *',
    isolationMode: 'local',
    networkMode: 'bridge',
    recommendedImage: '',
    requiredSecrets: ['SFTP_HOST', 'SFTP_USER', 'SFTP_PASSWORD'],
    body: getDefaultNativeConnectorJson('native_sftp', '/tmp/cronforge-exports'),
  },
  {
    id: 'native-smtp-zip',
    runtime: 'native_email',
    cron: '0 9 * * 1',
    isolationMode: 'local',
    networkMode: 'bridge',
    recommendedImage: '',
    requiredSecrets: ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'],
    body: getDefaultNativeConnectorJson('native_email', '/tmp/cronforge-exports'),
  },
  {
    id: 'win-powershell',
    runtime: 'powershell',
    cron: '30 1 * * *',
    isolationMode: 'local',
    networkMode: 'none',
    recommendedImage: 'mcr.microsoft.com/powershell:lts-alpine-3.20',
    requiredSecrets: ['APP_ENV'],
    body: `$ErrorActionPreference = "Stop"
$Stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$SourceDir = if ($env:EXPORT_DIR) { $env:EXPORT_DIR } else { Join-Path ([System.IO.Path]::GetTempPath()) "cronforge-win-logs" }

Write-Output "${m.psStart} ($Stamp) env=$($env:APP_ENV)"
New-Item -ItemType Directory -Force -Path $SourceDir | Out-Null
$SampleLog = Join-Path $SourceDir "service-$Stamp.log"
Set-Content -Path $SampleLog -Value "${m.psSampleLog} $Stamp"

$ArchivePath = Join-Path $SourceDir "logs-$Stamp.zip"
Compress-Archive -Path $SampleLog -DestinationPath $ArchivePath -Force
$Hash = (Get-FileHash -Path $ArchivePath -Algorithm SHA256).Hash
Write-Output "${m.psArchived}: $ArchivePath (SHA256=$Hash)"`,
  },
];

/**
 * Templates in the UI language: one structure for every language; labels and categories come
 * from `translations.ts`, script messages from TEMPLATE_SCRIPT_TEXT.
 */
export function getScriptTemplates(lang: Language): OperationalTemplate[] {
  const names = translations[lang].jobTemplates;
  return TEMPLATE_DEFS(TEMPLATE_SCRIPT_TEXT[lang]).map((def) => ({ ...def, ...names[def.id] }));
}

export function computeLineDiff(oldText: string, newText: string): Array<{ type: 'same' | 'add' | 'del'; text: string }> {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const result: Array<{ type: 'same' | 'add' | 'del'; text: string }> = [];
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i++) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a === b && a !== undefined) {
      result.push({ type: 'same', text: a });
    } else {
      if (a !== undefined) result.push({ type: 'del', text: a });
      if (b !== undefined) result.push({ type: 'add', text: b });
    }
  }
  return result;
}
