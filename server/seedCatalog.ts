import { z } from 'zod';
import type { BlackoutWindow, HolidayCalendarId, MisfirePolicy } from './types.js';

/**
 * Demo catalog written into an empty database on first start.
 *
 * Every job is defined once (schedule, runtime, policies, script structure); only the texts
 * change with the seed locale. Both locales share the `SeedText` type, so a text missing in one
 * language is a compile error, not a half-translated demo.
 */

/** Deterministic RFC 4122 UUID v4 identifiers, identical in every locale. */
export const SEED_JOB_IDS = {
  healthCheck: '11111111-1111-4111-8111-111111111101',
  nightlyBackup: '11111111-1111-4111-8111-111111111102',
  logCleanup: '11111111-1111-4111-8111-111111111103',
  dataQuality: '11111111-1111-4111-8111-111111111104',
  kpiReport: '11111111-1111-4111-8111-111111111105',
  apiSync: '11111111-1111-4111-8111-111111111106',
  sftpPartnerSync: '11111111-1111-4111-8111-111111111107',
  weeklyEmailReport: '11111111-1111-4111-8111-111111111108',
  erpBatchSync: '11111111-1111-4111-8111-111111111109',
} as const;

export type SeedJobKey = keyof typeof SEED_JOB_IDS;

export const SEED_LOCALES = ['it', 'en'] as const;
export type SeedLocale = (typeof SEED_LOCALES)[number];
export const DEFAULT_SEED_LOCALE: SeedLocale = 'it';

const seedLocaleSchema = z.enum(SEED_LOCALES);

/**
 * Reads CRONFORGE_SEED_LOCALE. Unset or empty means the default (Italian, the historical
 * behaviour). Any other value fails start-up: a typo must not silently seed the wrong language.
 */
export function resolveSeedLocale(raw: string | undefined): SeedLocale {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '') return DEFAULT_SEED_LOCALE;
  const parsed = seedLocaleSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `Invalid CRONFORGE_SEED_LOCALE "${raw}": expected one of ${SEED_LOCALES.join(', ')}`
    );
  }
  return parsed.data;
}

interface SeedJobText {
  name: string;
  slug: string;
  description: string;
  tags: string[];
}

export interface SeedText {
  jobs: Record<SeedJobKey, SeedJobText>;
  /** Lines printed by the demo scripts. Bash variables such as ${USAGE_PCT} stay literal. */
  messages: {
    monitorStart: string;
    monitorEnv: string;
    monitorSystem: string;
    monitorDiskHeader: string;
    monitorDiskUsage: string;
    monitorDiskWarning: string;
    monitorRuntimesHeader: string;
    monitorNotAvailable: string;
    monitorToken: string;
    monitorDone: string;
    backupStart: string;
    backupCreated: string;
    backupRotationComment: string;
    backupRotated: string;
    cleanupScan: string;
    cleanupDone: string;
    kpiAreas: [string, string, string];
    kpiSaved: string;
    apiSyncStart: string;
    apiSyncDryRunNote: string;
    apiSyncHttpError: string;
    apiSyncDone: string;
    erpSteps: [string, string, string, string, string];
  };
  blackout: { weekend: string; nightMaintenance: string };
  email: { subject: string; body: string };
  mountDescription: string;
  initialVersionNote: string;
  seedRuns: { monitorStart: string; monitorDone: string; apiSyncFailure: string };
}

export const SEED_TEXT: Record<SeedLocale, SeedText> = {
  it: {
    jobs: {
      healthCheck: {
        name: 'Controllo Salute Servizi e Risorse',
        slug: 'controllo-salute-servizi-risorse',
        description:
          'Verifica spazio disco, memoria, uptime e disponibilità dei runtime aziendali con segnalazione automatica in caso di soglie critiche.',
        tags: ['monitoring', 'infrastruttura', 'salute'],
      },
      nightlyBackup: {
        name: 'Backup e Archiviazione Notturna Cartelle',
        slug: 'backup-archiviazione-notturna',
        description:
          'Comprime le cartelle di lavoro/export in archivi datati .tar.gz con verifica integrità SHA-256 e rotazione automatica delle copie più vecchie.',
        tags: ['backup', 'continuita', 'archivio'],
      },
      logCleanup: {
        name: 'Pulizia Log e File Temporanei Scaduti',
        slug: 'pulizia-log-file-temporanei',
        description:
          'Rimuove file temporanei, export obsoleti e log più vecchi della soglia di retention configurata per prevenire la saturazione del disco.',
        tags: ['manutenzione', 'cleanup', 'log'],
      },
      dataQuality: {
        name: 'Validazione e Controllo Qualità Dati (CSV/JSON)',
        slug: 'validazione-controllo-qualita-dati',
        description:
          'Controlla flussi dati aziendali in ingresso (campi obbligatori, duplicati, importi anomali) e produce un report di conformità prima dell’import su ERP o BI.',
        tags: ['dati', 'etl', 'qualita'],
      },
      kpiReport: {
        name: 'Report KPI e Riconciliazione Giornaliera',
        slug: 'report-kpi-riconciliazione-giornaliera',
        description:
          'Aggrega i principali indicatori operativi e contabili della giornata lavorativa (volumi, scostamenti, SLA) salvando un riepilogo pronto per il management.',
        tags: ['report', 'kpi', 'riconciliazione'],
      },
      apiSync: {
        name: 'Sincronizzazione API e Sistemi Esterni (ERP/CRM)',
        slug: 'sincronizzazione-api-erp-crm',
        description:
          'Allinea periodicamente anagrafiche, ordini o stati tra gestionale interno e servizi REST esterni con chiave di idempotenza e retry automatico.',
        tags: ['api', 'integrazioni', 'erp'],
      },
      sftpPartnerSync: {
        name: 'Scambio File Partner via SFTP (Zero Script)',
        slug: 'scambio-file-partner-sftp',
        description:
          'Trasferisce automaticamente i file della cartella approvata verso il server SFTP di banche, corrieri o fornitori, saltando festivi italiani e finestra notturna.',
        tags: ['sftp', 'partner', 'edi'],
      },
      weeklyEmailReport: {
        name: 'Invio Report Settimanale via Email con Allegato Zip',
        slug: 'invio-report-settimanale-email',
        description:
          'Impacchetta automaticamente i report prodotti in un archivio Zip e li invia via SMTP a direzione o amministrazione ogni lunedì mattina (esclusi i festivi).',
        tags: ['email', 'report', 'amministrazione'],
      },
      erpBatchSync: {
        name: 'Sync Contabile ERP e Quadratura Batch',
        slug: 'sync-contabile-erp-quadratura-batch',
        description:
          'Pipeline batch multi-step: estrae le registrazioni giornaliere dall’ERP, verifica la quadratura IVA, genera il pacchetto archivio e valida il checksum SHA-256 con output live progressivo.',
        tags: ['erp', 'contabilita', 'batch', 'live'],
      },
    },
    messages: {
      monitorStart: '[Monitor] Avvio controllo salute servizi e risorse...',
      monitorEnv: 'Ambiente',
      monitorSystem: 'Sistema',
      monitorDiskHeader: '--- Utilizzo Disco ---',
      monitorDiskUsage: 'Occupazione disco root: ${USAGE_PCT}% (soglia avviso: ${DISK_WARN_PCT}%)',
      monitorDiskWarning: '[Monitor] ATTENZIONE: spazio disco oltre la soglia (${USAGE_PCT}%)',
      monitorRuntimesHeader: '--- Runtime Disponibili ---',
      monitorNotAvailable: 'n/d',
      monitorToken: 'Token monitoraggio caricato dal Vault (oscurato nei log)',
      monitorDone: '[Monitor] Controllo completato con successo.',
      backupStart: '[Backup] Avvio archiviazione cartella: ${SOURCE_DIR}',
      backupCreated: '[Backup] Archivio creato: ${SNAPSHOT} (${SIZE_BYTES} byte, sha256=${CHECKSUM})',
      backupRotationComment: 'Rotazione: mantiene solo le ultime N copie',
      backupRotated: '[Backup] Rotazione completata: ${REMAINING} archivi conservati (retention=${KEEP_COPIES}).',
      cleanupScan: "[Cleanup] Scansione '${TARGET_DIR}' per file più vecchi di ${RETENTION_DAYS} giorni...",
      cleanupDone: '[Cleanup] Completato: file iniziali=${BEFORE_COUNT}, rimossi=${DELETED}, residui=${AFTER_COUNT}.',
      kpiAreas: ['Ordini', 'Fatturazione', 'Spedizioni'],
      kpiSaved: '[KPI Report] Riepilogo salvato in:',
      apiSyncStart: '[API Sync] Avvio ciclo di sincronizzazione ERP/CRM:',
      apiSyncDryRunNote: 'Imposta TARGET_API_URL per eseguire la sincronizzazione live verso il gestionale.',
      apiSyncHttpError: '[API Sync] Risposta HTTP non valida:',
      apiSyncDone: '[API Sync] Sincronizzazione completata con stato HTTP',
      erpSteps: [
        '[1/5] Connessione al modulo contabile ERP (ambiente: ${APP_ENV:-production})...',
        '[2/5] Estrazione registrazioni prima nota e partitari (1.482 righe)...',
        '[3/5] Validazione codici IVA, centri di costo e quadratura dare/avere...',
        '[4/5] Generazione pacchetto esportazione consolidato e firma SHA-256...',
        '[5/5] Verifica checksum completata — 0 anomalie rilevate. Sync ERP terminato con successo.',
      ],
    },
    blackout: { weekend: 'Weekend', nightMaintenance: 'Manutenzione notturna' },
    email: {
      subject: 'Report settimanale automatico',
      body: 'In allegato l’archivio aggiornato dei report generati automaticamente.',
    },
    mountDescription: 'Directory staging approvata per archivi temporanei, zip ed export report.',
    initialVersionNote: 'Versione iniziale libreria aziendale',
    seedRuns: {
      monitorStart: '[Monitor] Avvio controllo salute servizi e risorse...',
      monitorDone: '[Monitor] Controllo completato con successo.',
      apiSyncFailure: 'Timeout temporaneo endpoint ERP esterno (HTTP 503)',
    },
  },
  en: {
    jobs: {
      healthCheck: {
        name: 'Service and Resource Health Check',
        slug: 'service-resource-health-check',
        description:
          'Checks disk space, memory, uptime and the availability of business runtimes, with an automatic warning when a threshold is crossed.',
        tags: ['monitoring', 'infrastructure', 'health'],
      },
      nightlyBackup: {
        name: 'Nightly Folder Backup and Archive',
        slug: 'nightly-folder-backup-archive',
        description:
          'Compresses working and export folders into dated .tar.gz archives, verifies them with SHA-256 and rotates the oldest copies automatically.',
        tags: ['backup', 'continuity', 'archive'],
      },
      logCleanup: {
        name: 'Expired Log and Temp File Cleanup',
        slug: 'expired-log-temp-file-cleanup',
        description:
          'Removes temporary files, stale exports and logs older than the configured retention, so the disk never fills up.',
        tags: ['maintenance', 'cleanup', 'logs'],
      },
      dataQuality: {
        name: 'Data Validation and Quality Check (CSV/JSON)',
        slug: 'data-validation-quality-check',
        description:
          'Checks incoming business data (required fields, duplicates, abnormal amounts) and produces a compliance report before the import into ERP or BI.',
        tags: ['data', 'etl', 'quality'],
      },
      kpiReport: {
        name: 'Daily KPI and Reconciliation Report',
        slug: 'daily-kpi-reconciliation-report',
        description:
          'Aggregates the day’s main operational and accounting indicators (volumes, variances, SLA) into a summary ready for management.',
        tags: ['report', 'kpi', 'reconciliation'],
      },
      apiSync: {
        name: 'API and External Systems Sync (ERP/CRM)',
        slug: 'api-external-systems-sync-erp-crm',
        description:
          'Periodically aligns master data, orders or statuses between the in-house ERP and external REST services, with an idempotency key and automatic retry.',
        tags: ['api', 'integrations', 'erp'],
      },
      sftpPartnerSync: {
        name: 'Partner File Exchange via SFTP (No Script)',
        slug: 'partner-file-exchange-sftp',
        description:
          'Transfers the files of the approved folder to the SFTP server of banks, carriers or suppliers, skipping Italian holidays and the night window.',
        tags: ['sftp', 'partners', 'edi'],
      },
      weeklyEmailReport: {
        name: 'Weekly Email Report with Zip Attachment',
        slug: 'weekly-email-report-zip',
        description:
          'Packs the generated reports into a Zip archive and emails it via SMTP to management or accounting every Monday morning (holidays excluded).',
        tags: ['email', 'report', 'accounting'],
      },
      erpBatchSync: {
        name: 'ERP Ledger Sync and Batch Reconciliation',
        slug: 'erp-ledger-sync-batch-reconciliation',
        description:
          'Multi-step batch pipeline: extracts the day’s entries from the ERP, reconciles VAT, builds the archive package and verifies its SHA-256 checksum with live progressive output.',
        tags: ['erp', 'accounting', 'batch', 'live'],
      },
    },
    messages: {
      monitorStart: '[Monitor] Starting service and resource health check...',
      monitorEnv: 'Environment',
      monitorSystem: 'System',
      monitorDiskHeader: '--- Disk Usage ---',
      monitorDiskUsage: 'Root disk usage: ${USAGE_PCT}% (warning threshold: ${DISK_WARN_PCT}%)',
      monitorDiskWarning: '[Monitor] WARNING: disk usage above threshold (${USAGE_PCT}%)',
      monitorRuntimesHeader: '--- Available Runtimes ---',
      monitorNotAvailable: 'n/a',
      monitorToken: 'Monitoring token loaded from the Vault (redacted in logs)',
      monitorDone: '[Monitor] Check completed successfully.',
      backupStart: '[Backup] Archiving folder: ${SOURCE_DIR}',
      backupCreated: '[Backup] Archive created: ${SNAPSHOT} (${SIZE_BYTES} bytes, sha256=${CHECKSUM})',
      backupRotationComment: 'Rotation: keep only the latest N copies',
      backupRotated: '[Backup] Rotation completed: ${REMAINING} archives kept (retention=${KEEP_COPIES}).',
      cleanupScan: "[Cleanup] Scanning '${TARGET_DIR}' for files older than ${RETENTION_DAYS} days...",
      cleanupDone: '[Cleanup] Completed: files before=${BEFORE_COUNT}, removed=${DELETED}, remaining=${AFTER_COUNT}.',
      kpiAreas: ['Orders', 'Invoicing', 'Shipments'],
      kpiSaved: '[KPI Report] Summary saved to:',
      apiSyncStart: '[API Sync] Starting ERP/CRM sync cycle:',
      apiSyncDryRunNote: 'Set TARGET_API_URL to run the live sync against the ERP.',
      apiSyncHttpError: '[API Sync] Invalid HTTP response:',
      apiSyncDone: '[API Sync] Sync completed with HTTP status',
      erpSteps: [
        '[1/5] Connecting to the ERP accounting module (environment: ${APP_ENV:-production})...',
        '[2/5] Extracting journal entries and ledgers (1,482 rows)...',
        '[3/5] Validating VAT codes, cost centres and debit/credit balance...',
        '[4/5] Building the consolidated export package and SHA-256 signature...',
        '[5/5] Checksum verified — 0 anomalies found. ERP sync completed successfully.',
      ],
    },
    blackout: { weekend: 'Weekend', nightMaintenance: 'Night maintenance' },
    email: {
      subject: 'Automatic weekly report',
      body: 'Attached is the updated archive of the automatically generated reports.',
    },
    mountDescription: 'Approved staging directory for temporary archives, zip files and report exports.',
    initialVersionNote: 'Initial version of the business library',
    seedRuns: {
      monitorStart: '[Monitor] Starting service and resource health check...',
      monitorDone: '[Monitor] Check completed successfully.',
      apiSyncFailure: 'Temporary timeout of the external ERP endpoint (HTTP 503)',
    },
  },
};

export interface SeedJobDef {
  id: string;
  name: string;
  slug: string;
  description: string;
  tags: string[];
  runtime: string;
  status: 'ACTIVE' | 'PAUSED';
  cronExpression: string;
  timezone: string;
  timeoutSeconds: number;
  maxRetries: number;
  retryBackoffSec: number;
  concurrencyPolicy: 'FORBID_OVERLAP' | 'ALLOW' | 'REPLACE';
  misfirePolicy: MisfirePolicy;
  misfireGraceSec: number;
  holidayCalendar: HolidayCalendarId;
  blackoutWindows: BlackoutWindow[];
  expectedExitCode: number;
  secretKeys: string[];
  allowedMountIds?: string[];
  scriptBody: string;
}

/** Builds the demo job catalog in the given locale. Structure and IDs never depend on the locale. */
export function buildSeedJobs(locale: SeedLocale): SeedJobDef[] {
  const text = SEED_TEXT[locale];
  const m = text.messages;
  const job = (key: SeedJobKey) => ({ id: SEED_JOB_IDS[key], ...text.jobs[key] });

  return [
    {
      ...job('healthCheck'),
      runtime: 'bash',
      status: 'ACTIVE',
      cronExpression: '*/15 * * * *',
      timezone: 'Europe/Rome',
      timeoutSeconds: 30,
      maxRetries: 1,
      retryBackoffSec: 5,
      concurrencyPolicy: 'FORBID_OVERLAP',
      misfirePolicy: 'SKIP',
      misfireGraceSec: 60,
      holidayCalendar: 'none',
      blackoutWindows: [],
      expectedExitCode: 0,
      secretKeys: ['APP_ENV', 'MONITOR_API_SECRET'],
      scriptBody: `#!/usr/bin/env bash
set -euo pipefail

DISK_WARN_PCT="\${DISK_WARN_PCT:-85}"
echo "${m.monitorStart}"
echo "${m.monitorEnv}: \${APP_ENV:-production}"
echo "Timestamp (UTC): $(date -u +"%Y-%m-%dT%H:%M:%SZ")"
echo "${m.monitorSystem}: $(uname -srm)"
echo "${m.monitorDiskHeader}"
df -h / | head -n 5
USAGE_PCT=$(df -P / | awk 'NR==2 {gsub("%",""); print $5}')
echo "${m.monitorDiskUsage}"
if [[ "\${USAGE_PCT:-0}" -ge "\${DISK_WARN_PCT}" ]]; then
  echo "${m.monitorDiskWarning}" >&2
fi
echo "${m.monitorRuntimesHeader}"
echo "bash: $(bash --version | head -n 1)"
echo "node: $(node -v 2>/dev/null || echo '${m.monitorNotAvailable}')"
echo "python3: $(python3 --version 2>/dev/null || echo '${m.monitorNotAvailable}')"
if [[ -n "\${MONITOR_API_SECRET:-}" ]]; then
  echo "${m.monitorToken}: \${MONITOR_API_SECRET}"
fi
echo "${m.monitorDone}"`,
    },
    {
      ...job('nightlyBackup'),
      runtime: 'bash',
      status: 'ACTIVE',
      cronExpression: '0 2 * * *',
      timezone: 'Europe/Rome',
      timeoutSeconds: 120,
      maxRetries: 2,
      retryBackoffSec: 15,
      concurrencyPolicy: 'FORBID_OVERLAP',
      misfirePolicy: 'RUN_ONCE',
      misfireGraceSec: 300,
      holidayCalendar: 'none',
      blackoutWindows: [],
      expectedExitCode: 0,
      secretKeys: ['APP_ENV'],
      scriptBody: `#!/usr/bin/env bash
set -euo pipefail

SOURCE_DIR="\${EXPORT_DIR:-/tmp/cronforge-exports}"
ARCHIVE_DIR="\${SOURCE_DIR}/backups"
KEEP_COPIES="\${BACKUP_KEEP_COPIES:-7}"
STAMP=$(date -u +"%Y%m%d-%H%M%S")

mkdir -p "\${SOURCE_DIR}" "\${ARCHIVE_DIR}"
SNAPSHOT="\${ARCHIVE_DIR}/backup-\${STAMP}.tar.gz"

echo "${m.backupStart}"
printf "backup_ts=%s\\nenv=%s\\n" "\${STAMP}" "\${APP_ENV:-production}" > "\${SOURCE_DIR}/last-backup-manifest.txt"
tar --exclude='backups' -czf "\${SNAPSHOT}" -C "\${SOURCE_DIR}" .
CHECKSUM=$(sha256sum "\${SNAPSHOT}" | awk '{print $1}')
SIZE_BYTES=$(wc -c < "\${SNAPSHOT}")
echo "${m.backupCreated}"

# ${m.backupRotationComment}
ls -1t "\${ARCHIVE_DIR}"/backup-*.tar.gz 2>/dev/null | tail -n +$((KEEP_COPIES + 1)) | xargs -r rm -f
REMAINING=$(ls -1 "\${ARCHIVE_DIR}"/backup-*.tar.gz 2>/dev/null | wc -l)
echo "${m.backupRotated}"`,
    },
    {
      ...job('logCleanup'),
      runtime: 'bash',
      status: 'ACTIVE',
      cronExpression: '30 3 * * 0',
      timezone: 'Europe/Rome',
      timeoutSeconds: 90,
      maxRetries: 1,
      retryBackoffSec: 10,
      concurrencyPolicy: 'FORBID_OVERLAP',
      misfirePolicy: 'SKIP',
      misfireGraceSec: 300,
      holidayCalendar: 'none',
      blackoutWindows: [],
      expectedExitCode: 0,
      secretKeys: ['APP_ENV'],
      scriptBody: `#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="\${CLEANUP_DIR:-/tmp/cronforge-exports}"
RETENTION_DAYS="\${RETENTION_DAYS:-14}"
mkdir -p "\${TARGET_DIR}"

echo "${m.cleanupScan}"
BEFORE_COUNT=$(find "\${TARGET_DIR}" -maxdepth 2 -type f | wc -l)
DELETED=$(find "\${TARGET_DIR}" -maxdepth 2 -type f -name "*.tmp" -o -name "*.log" -mtime "+\${RETENTION_DAYS}" | wc -l)
find "\${TARGET_DIR}" -maxdepth 2 -type f \\( -name "*.tmp" -o -name "*.log" \\) -mtime "+\${RETENTION_DAYS}" -delete
AFTER_COUNT=$(find "\${TARGET_DIR}" -maxdepth 2 -type f | wc -l)
echo "${m.cleanupDone}"`,
    },
    {
      ...job('dataQuality'),
      runtime: 'python3',
      status: 'ACTIVE',
      cronExpression: '0 7 * * 1-5',
      timezone: 'Europe/Rome',
      timeoutSeconds: 60,
      maxRetries: 1,
      retryBackoffSec: 10,
      concurrencyPolicy: 'FORBID_OVERLAP',
      misfirePolicy: 'RUN_ONCE',
      misfireGraceSec: 180,
      holidayCalendar: 'IT',
      blackoutWindows: [],
      expectedExitCode: 0,
      secretKeys: ['APP_ENV'],
      scriptBody: `import csv, io, json, os, pathlib, datetime

export_dir = pathlib.Path(os.environ.get("EXPORT_DIR", "/tmp/cronforge-exports"))
input_file = export_dir / os.environ.get("INPUT_CSV", "incoming-orders.csv")

if input_file.exists():
    raw_csv = input_file.read_text(encoding="utf-8")
    source_label = str(input_file)
else:
    source_label = "sample-dataset"
    raw_csv = """record_id,customer_code,amount,currency
DOC-1001,CUST-01,1250.00,EUR
DOC-1002,CUST-02,840.50,EUR
DOC-1003,CUST-03,3190.00,EUR
DOC-1004,CUST-04,495.25,EUR"""

rows = list(csv.DictReader(io.StringIO(raw_csv)))
seen_ids = set()
anomalies = []
total_amount = 0.0

for idx, row in enumerate(rows, start=1):
    rid = (row.get("record_id") or "").strip()
    cust = (row.get("customer_code") or "").strip()
    if not rid or not cust:
        anomalies.append({"row": idx, "issue": "missing_required_field"})
    if rid in seen_ids:
        anomalies.append({"row": idx, "issue": f"duplicate_id:{rid}"})
    seen_ids.add(rid)
    try:
        val = float(row.get("amount", 0))
        if val < 0:
            anomalies.append({"row": idx, "issue": "negative_amount"})
        total_amount += val
    except ValueError:
        anomalies.append({"row": idx, "issue": "invalid_amount"})

summary = {
    "checked_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "source": source_label,
    "records_checked": len(rows),
    "total_amount": round(total_amount, 2),
    "anomalies_count": len(anomalies),
    "status": "VALID" if not anomalies else "WARNING",
}
print(json.dumps(summary, indent=2))`,
    },
    {
      ...job('kpiReport'),
      runtime: 'node',
      status: 'ACTIVE',
      cronExpression: '30 8 * * 1-5',
      timezone: 'Europe/Rome',
      timeoutSeconds: 45,
      maxRetries: 1,
      retryBackoffSec: 10,
      concurrencyPolicy: 'FORBID_OVERLAP',
      misfirePolicy: 'RUN_ONCE',
      misfireGraceSec: 180,
      holidayCalendar: 'IT',
      blackoutWindows: [],
      expectedExitCode: 0,
      secretKeys: ['APP_ENV'],
      scriptBody: `import fs from 'node:fs';
import path from 'node:path';

const exportDir = process.env.EXPORT_DIR || '/tmp/cronforge-exports';
fs.mkdirSync(exportDir, { recursive: true });

const batches = [
  { area: '${m.kpiAreas[0]}', expected: 142, processed: 142, amountEur: 48210.5 },
  { area: '${m.kpiAreas[1]}', expected: 98, processed: 98, amountEur: 39150.0 },
  { area: '${m.kpiAreas[2]}', expected: 135, processed: 134, amountEur: 12400.0 },
];

const totalExpected = batches.reduce((s, b) => s + b.expected, 0);
const totalProcessed = batches.reduce((s, b) => s + b.processed, 0);
const report = {
  generatedAt: new Date().toISOString(),
  env: process.env.APP_ENV || 'production',
  completionRatePct: Number(((totalProcessed / totalExpected) * 100).toFixed(2)),
  varianceItems: totalExpected - totalProcessed,
  totalValueEur: Number(batches.reduce((s, b) => s + b.amountEur, 0).toFixed(2)),
  breakdown: batches,
};

const outFile = path.join(exportDir, 'daily-kpi-report.json');
fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
console.log('${m.kpiSaved}', outFile);
console.log(JSON.stringify(report, null, 2));`,
    },
    {
      ...job('apiSync'),
      runtime: 'node',
      status: 'ACTIVE',
      cronExpression: '*/30 * * * *',
      timezone: 'Europe/Rome',
      timeoutSeconds: 30,
      maxRetries: 2,
      retryBackoffSec: 15,
      concurrencyPolicy: 'FORBID_OVERLAP',
      misfirePolicy: 'SKIP',
      misfireGraceSec: 120,
      holidayCalendar: 'none',
      blackoutWindows: [{ id: 'bw_weekend_sync', label: text.blackout.weekend, type: 'weekdays', weekdays: [0, 6] }],
      expectedExitCode: 0,
      secretKeys: ['APP_ENV', 'BACKUP_BUCKET_TOKEN'],
      scriptBody: `const targetUrl = process.env.TARGET_API_URL || '';
const token = process.env.BACKUP_BUCKET_TOKEN || '';
const syncWindow = new Date().toISOString();

console.log('${m.apiSyncStart}', syncWindow);
if (!targetUrl) {
  console.log(JSON.stringify({
    mode: 'dry-validation',
    note: '${m.apiSyncDryRunNote}',
    env: process.env.APP_ENV || 'production',
    authConfigured: Boolean(token),
    recordsQueued: 24,
    status: 'READY',
  }, null, 2));
  process.exit(0);
}

const res = await fetch(targetUrl, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Idempotency-Key': 'sync-' + syncWindow.slice(0, 16),
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  },
  body: JSON.stringify({ syncedAt: syncWindow, source: 'cronforge' }),
});

if (!res.ok) {
  console.error('${m.apiSyncHttpError}', res.status);
  process.exit(1);
}
console.log('${m.apiSyncDone}', res.status);`,
    },
    {
      ...job('sftpPartnerSync'),
      runtime: 'native_sftp',
      status: 'PAUSED',
      cronExpression: '0 */2 * * *',
      timezone: 'Europe/Rome',
      timeoutSeconds: 90,
      maxRetries: 2,
      retryBackoffSec: 30,
      concurrencyPolicy: 'FORBID_OVERLAP',
      misfirePolicy: 'RUN_ONCE',
      misfireGraceSec: 180,
      holidayCalendar: 'IT',
      blackoutWindows: [
        {
          id: 'bw_night_maint',
          label: text.blackout.nightMaintenance,
          type: 'daily_window',
          startTime: '01:00',
          endTime: '04:00',
        },
      ],
      expectedExitCode: 0,
      secretKeys: ['SFTP_HOST', 'SFTP_USER', 'SFTP_PASSWORD'],
      allowedMountIds: ['mnt_demo_exports'],
      scriptBody: JSON.stringify(
        {
          operation: 'upload_dir',
          host: '',
          port: 22,
          username: '',
          hostEnvKey: 'SFTP_HOST',
          userEnvKey: 'SFTP_USER',
          passwordEnvKey: 'SFTP_PASSWORD',
          privateKeyEnvKey: 'SFTP_PRIVATE_KEY',
          localPath: '/tmp/cronforge-exports',
          remotePath: '/incoming/partner',
          filePattern: '*',
          hostKeyFingerprint: '',
        },
        null,
        2
      ),
    },
    {
      ...job('weeklyEmailReport'),
      runtime: 'native_email',
      status: 'PAUSED',
      cronExpression: '0 9 * * 1',
      timezone: 'Europe/Rome',
      timeoutSeconds: 60,
      maxRetries: 2,
      retryBackoffSec: 20,
      concurrencyPolicy: 'FORBID_OVERLAP',
      misfirePolicy: 'RUN_ONCE',
      misfireGraceSec: 300,
      holidayCalendar: 'IT',
      blackoutWindows: [],
      expectedExitCode: 0,
      secretKeys: ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'],
      allowedMountIds: ['mnt_demo_exports'],
      scriptBody: JSON.stringify(
        {
          operation: 'send_email',
          to: 'amministrazione@azienda.example',
          cc: '',
          subject: text.email.subject,
          bodyText: text.email.body,
          attachMode: 'zip_folder',
          attachmentPath: '/tmp/cronforge-exports',
          attachmentName: 'report_{date}.zip',
          hostEnvKey: 'SMTP_HOST',
          portEnvKey: 'SMTP_PORT',
          userEnvKey: 'SMTP_USER',
          passEnvKey: 'SMTP_PASS',
          fromEnvKey: 'SMTP_FROM',
        },
        null,
        2
      ),
    },
    {
      ...job('erpBatchSync'),
      runtime: 'bash',
      status: 'ACTIVE',
      cronExpression: '*/10 * * * *',
      timezone: 'Europe/Rome',
      timeoutSeconds: 90,
      maxRetries: 1,
      retryBackoffSec: 10,
      concurrencyPolicy: 'FORBID_OVERLAP',
      misfirePolicy: 'SKIP',
      misfireGraceSec: 120,
      holidayCalendar: 'IT',
      blackoutWindows: [],
      expectedExitCode: 0,
      secretKeys: ['APP_ENV'],
      scriptBody: `#!/usr/bin/env bash
set -euo pipefail

echo "${m.erpSteps[0]}"
sleep 4
echo "${m.erpSteps[1]}"
sleep 5
echo "${m.erpSteps[2]}"
sleep 5
echo "${m.erpSteps[3]}"
sleep 5
echo "${m.erpSteps[4]}"`,
    },
  ];
}
