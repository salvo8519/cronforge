export type ApiDocsLocale = 'en' | 'it';

export function normalizeApiDocsLocale(raw?: unknown): ApiDocsLocale {
  const v = String(raw ?? '').trim().toLowerCase();
  return v === 'it' || v.startsWith('it-') ? 'it' : 'en';
}

function t(locale: ApiDocsLocale, en: string, it: string): string {
  return locale === 'it' ? it : en;
}

export function buildOpenApiSpec(baseUrl = '', locale: ApiDocsLocale = 'en') {
  const L = (en: string, it: string) => t(locale, en, it);

  return {
    openapi: '3.1.0',
    info: {
      title: L('CronForge API', 'CronForge API'),
      version: '1.0.0',
      summary: L(
        'Enterprise automation API v1 to schedule, run, monitor, and govern recurring business and IT processes.',
        'API aziendale v1 per pianificare, eseguire, monitorare e governare i processi automatici di business e IT.'
      ),
      description: L(
        [
          '**Automate, monitor, and govern recurring business processes from any ERP, backend service, or CI/CD pipeline.**',
          '',
          'CronForge exposes a unified REST API v1 to create, schedule (with national holiday calendars, blackout windows, and misfire policies), trigger, monitor, and audit operational automations — spanning **scripts (Bash, Python, Node.js, PowerShell), HTTP webhooks, ephemeral containers, and native SFTP, Email/SMTP, and Archive connectors**.',
          '',
          '### Architecture & Contract Highlights',
          '- **Standard v1 Envelope**: Every JSON response follows a consistent structure (`api_version`, `request_id`, `timestamp`, `success`, `data`, `meta`, `error`).',
          '- **Async Integration Ready**: Supports idempotent dispatch (`Idempotency-Key`), versioned result pull & acknowledgement (`cronforge.result.v1`), and pre-signed S3 Claim-Check artifacts.',
          '- **Enterprise Governance**: Protected by scoped Bearer API keys or HttpOnly sessions + CSRF, customizable RBAC permissions, AES-256-GCM secret redaction, and tamper-evident SHA-256 + Merkle audit logging.',
          '',
          '### Quick Verification Guide',
          '1. **Check status (no auth)**: Call `GET /api/v1/health` to verify database, scheduler, and uptime.',
          '2. **Get a test Bearer token (dev/demo mode)**: Call `POST /api/v1/auth/demo-login` with `{ "role": "platform_admin" }` and copy `data.sessionToken`.',
          '3. **Authorize**: Open **Authentication → BearerApiKey**, paste the `sessionToken`, and test any endpoint below.',
          '4. **Inspect runs and metrics**: Call `GET /api/v1/dashboard/summary`, `GET /api/v1/runs`, `GET /api/v1/runs/{runId}/logs`, or `GET /metrics`.',
        ].join('\n'),
        [
          '**Automatizza, monitora e governa i processi aziendali ricorrenti da qualsiasi ERP, servizio backend o pipeline CI/CD.**',
          '',
          'CronForge espone un\'API REST v1 unificata per creare, pianificare (con calendari festivi nazionali, finestre di esclusione e policy misfire), avviare, monitorare e verificare automazioni operative — inclusi **script (Bash, Python, Node.js, PowerShell), chiamate HTTP, container effimeri e connettori nativi SFTP, Email/SMTP e Archivi**.',
          '',
          '### Architettura e Contratto API',
          '- **Envelope Standard v1**: Ogni risposta JSON segue una struttura uniforme (`api_version`, `request_id`, `timestamp`, `success`, `data`, `meta`, `error`).',
          '- **Integrazione Asincrona Enterprise**: Supporta avvio idempotente (`Idempotency-Key`), ritiro e conferma risultati versionati (`cronforge.result.v1`) e artefatti S3 Claim-Check con URL pre-firmati.',
          '- **Governance e Sicurezza**: Protetta da chiavi API Bearer con scope o sessioni HttpOnly + CSRF, matrice permessi RBAC, oscuramento automatico dei segreti AES-256-GCM e Audit Log antimanomissione SHA-256 + Merkle.',
          '',
          '### Guida Rapida alla Verifica',
          '1. **Verifica stato (senza autenticazione)**: Chiama `GET /api/v1/health` per controllare database, scheduler e uptime.',
          '2. **Ottieni un token di test (modalità demo)**: Chiama `POST /api/v1/auth/demo-login` con `{ "role": "platform_admin" }` e copia `data.sessionToken`.',
          '3. **Autorizza le chiamate**: Apri **Authentication → BearerApiKey**, incolla il `sessionToken` e prova qualsiasi endpoint.',
          '4. **Controlla esecuzioni e metriche**: Chiama `GET /api/v1/dashboard/summary`, `GET /api/v1/runs`, `GET /api/v1/runs/{runId}/logs` oppure `GET /metrics`.',
        ].join('\n')
      ),
      license: {
        name: 'Apache 2.0',
        url: 'https://www.apache.org/licenses/LICENSE-2.0.html',
      },
    },
    servers: [
      {
        url: baseUrl || '/',
        description: L('CronForge Live Control Plane', 'CronForge Control Plane Live'),
      },
    ],
    tags: [
      {
        name: 'System',
        description: L('Health, readiness, DB dialect, HA leader status, and cluster diagnostics', 'Salute sistema, readiness, dialetto DB, stato HA leader e diagnostica'),
      },
      {
        name: 'Auth',
        description: L('Demo quick-login, credential login, TOTP MFA, OIDC SSO, and session identity', 'Quick-login demo, login credenziali, TOTP MFA, OIDC SSO e identità sessione'),
      },
      {
        name: 'Operations',
        description: L('Operational KPIs, 24h success rate, active runs, upcoming schedules, and live SSE streams', 'KPI operativi, tasso di successo 24h, run attivi, prossime esecuzioni e stream SSE live'),
      },
      {
        name: 'Runs',
        description: L('Verify if, when, and how jobs executed — timestamps, duration, exit codes, runtime, logs, and termination', 'Verifica se, quando e come i job sono stati eseguiti — timestamp, durata, exit code, runtime, log e terminazione'),
      },
      {
        name: 'Jobs',
        description: L('Versioned job authoring, cron preview, diff/rollback, and on-demand execution', 'Creazione job versionati, anteprima cron, diff/rollback ed esecuzione on-demand'),
      },
      {
        name: 'Observability',
        description: L('Prometheus /metrics exposition and OpenTelemetry W3C OTLP tracing', 'Esposizione metriche Prometheus /metrics e tracing OpenTelemetry W3C OTLP'),
      },
      {
        name: 'Async API',
        description: L(
          'Idempotent 202 Accepted dispatch, versioned cronforge.result.v1 Pull + ACK state machine, and Claim-Check Garage S3 artifact retrieval',
          'Dispatch asincrono idempotente 202 Accepted, Pull + ACK versionato cronforge.result.v1 e prelievo controllato artefatti Claim-Check su Garage S3'
        ),
      },
      {
        name: 'Events & Outbox',
        description: L(
          'Transactional Outbox log, pluggable EventSink topology (NATS JetStream native + zero-lock-in Kafka adapter), and event-driven State-Transition Rules',
          'Transactional Outbox, topologia EventSink pluggabile (NATS JetStream nativo + adapter Kafka zero-lock-in) e regole reattive su cambi di stato'
        ),
      },
      {
        name: 'DAG',
        description: L('Visual workflow dependencies, cycle detection, and typed XCom data handoffs', 'Dipendenze DAG visuali, rilevamento cicli e passaggio dati tipizzati XCom'),
      },
      {
        name: 'DLQ',
        description: L('Dead-Letter Queue inspection and single/bulk failed-run replay', 'Ispezione Dead-Letter Queue e replay singolo o massivo dei job falliti'),
      },
      {
        name: 'Connectors',
        description: L('Non-blocking connection verification for NAS mounts, SFTP, and SMTP', 'Test connessione non bloccanti per mount NAS, SFTP e SMTP'),
      },
      {
        name: 'Vault',
        description: L('AES-256-GCM envelope-encrypted secrets and zero-downtime HKDF-SHA256 KMS key rotation', 'Segreti cifrati AES-256-GCM e rotazione chiavi KMS HKDF-SHA256 a zero-downtime'),
      },
      {
        name: 'Webhooks',
        description: L('HMAC-SHA256 signed event notifications and delivery retries', 'Notifiche evento firmate HMAC-SHA256 e retry consegne'),
      },
      {
        name: 'API Keys',
        description: L('Scoped Bearer API keys with tiered sliding-window rate limits', 'API key Bearer con scope granulari e rate limiting sliding-window'),
      },
      {
        name: 'RBAC',
        description: L('Users, custom roles, and fine-grained permission matrix', 'Utenti, ruoli personalizzati e matrice permessi granulare'),
      },
      {
        name: 'Fleet',
        description: L('Remote Agent enrollment, mTLS pinning, adaptive SSE/NATS transport, and Ed25519 releases', 'Enrollment Remote Agent, pinning mTLS, trasporto adattivo SSE/NATS e release firmate Ed25519'),
      },
      {
        name: 'High-Scale',
        description: L('Deuxfleurs Garage S3 offload, NATS JetStream, HA leader election, and schema migrations', 'Offload S3 Deuxfleurs Garage, NATS JetStream, leader election HA e migrazioni schema'),
      },
      {
        name: 'Governance',
        description: L('Immutable SHA-256 hash-chained Audit Log, Merkle anchoring, and encrypted backups', 'Audit Log immutabile SHA-256, ancoraggio Merkle e backup cifrati'),
      },
    ],
    components: {
      securitySchemes: {
        BearerApiKey: {
          type: 'http',
          scheme: 'bearer',
          description: L(
            'Scoped API Key (`cf_live_...`), session token from `POST /api/v1/auth/demo-login` or `/api/v1/auth/login`, or Prometheus metrics token (`cf_metrics_...`).',
            'API Key con scope (`cf_live_...`), session token ottenuto da `POST /api/v1/auth/demo-login` o `/api/v1/auth/login`, oppure token metriche Prometheus (`cf_metrics_...`).'
          ),
        },
        SessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'cf_session',
          description: L(
            'HttpOnly session cookie (requires `X-CSRF-Token` + `X-Requested-With: CronForge` on mutating requests).',
            'Cookie di sessione HttpOnly (richiede `X-CSRF-Token` + `X-Requested-With: CronForge` sulle chiamate mutanti).'
          ),
        },
      },
      schemas: {
        ApiEnvelope: {
          type: 'object',
          properties: {
            api_version: { type: 'string', enum: ['v1'], example: 'v1' },
            request_id: { type: 'string', example: 'req_9f42a1b8c3d0' },
            timestamp: { type: 'string', format: 'date-time', example: '2026-12-04T10:15:00.000Z' },
            success: { type: 'boolean', example: true },
            data: { type: 'object', nullable: true },
            meta: { type: 'object', nullable: true },
            error: {
              type: 'object',
              nullable: true,
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
              },
            },
          },
        },
        DemoLoginRequest: {
          type: 'object',
          required: ['role'],
          properties: {
            role: {
              type: 'string',
              enum: ['platform_admin', 'job_operator', 'auditor'],
              example: 'platform_admin',
              description: L('Pre-seeded demo role to authenticate as.', 'Ruolo demo preconfigurato con cui autenticarsi.'),
            },
          },
        },
        LoginRequest: {
          type: 'object',
          required: ['email', 'password'],
          properties: {
            email: { type: 'string', format: 'email', example: 'admin@cronforge.io' },
            password: { type: 'string', format: 'password', example: '<your-password>' },
            totpCode: { type: 'string', example: '123456', description: L('Optional 6-digit TOTP MFA code when MFA is enabled.', 'Codice TOTP MFA opzionale a 6 cifre se MFA è attivo.') },
          },
        },
        BlackoutWindow: {
          type: 'object',
          required: ['id', 'type'],
          properties: {
            id: { type: 'string', example: 'blk_night_maint' },
            label: { type: 'string', example: 'Nightly Maintenance Window' },
            type: { type: 'string', enum: ['date', 'date_range', 'daily_window', 'weekdays'], example: 'daily_window' },
            date: { type: 'string', example: '2026-12-25', description: L('Single excluded date (YYYY-MM-DD) when type=date.', 'Data singola esclusa (YYYY-MM-DD) per type=date.') },
            startDate: { type: 'string', example: '2026-08-10', description: L('Start date (YYYY-MM-DD) when type=date_range.', 'Data inizio (YYYY-MM-DD) per type=date_range.') },
            endDate: { type: 'string', example: '2026-08-20', description: L('End date (YYYY-MM-DD) when type=date_range.', 'Data fine (YYYY-MM-DD) per type=date_range.') },
            startTime: { type: 'string', example: '23:00', description: L('Window start (HH:MM) when type=daily_window (supports overnight ranges).', 'Inizio fascia (HH:MM) per type=daily_window (supporta fasce notturne).') },
            endTime: { type: 'string', example: '02:00', description: L('Window end (HH:MM) when type=daily_window.', 'Fine fascia (HH:MM) per type=daily_window.') },
            weekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, example: [0, 6], description: L('Excluded weekdays (0=Sun..6=Sat) when type=weekdays.', 'Giorni settimana esclusi (0=Dom..6=Sab) per type=weekdays.') },
          },
        },
        CronPreviewRequest: {
          type: 'object',
          required: ['expression'],
          properties: {
            expression: { type: 'string', example: '*/15 * * * *', description: L('Standard 5-field cron expression.', 'Espressione cron standard a 5 campi.') },
            timezone: { type: 'string', example: 'Europe/Rome' },
            count: { type: 'integer', minimum: 1, maximum: 10, example: 5 },
            holidayCalendar: { type: 'string', enum: ['none', 'IT', 'US', 'EU'], default: 'none', description: L('Optional national/regional public holiday calendar to skip.', 'Calendario festività opzionale da saltare automaticamente.') },
            blackoutWindows: { type: 'array', items: { $ref: '#/components/schemas/BlackoutWindow' }, description: L('Optional custom exclusion windows; skipped timestamps are returned in skippedSamples.', 'Finestre di esclusione personalizzate; le occorrenze saltate sono restituite in skippedSamples.') },
          },
        },
        JobCreateRequest: {
          type: 'object',
          required: ['name', 'runtime', 'cronExpression', 'scriptBody'],
          properties: {
            name: { type: 'string', example: 'ERP Health & Heartbeat Check' },
            description: { type: 'string', example: 'Verifies ERP pipeline readiness and logs host telemetry.' },
            runtime: {
              type: 'string',
              enum: ['bash', 'python3', 'node', 'powershell', 'http', 'native_files', 'native_sftp', 'native_email'],
              example: 'bash',
            },
            cronExpression: { type: 'string', example: '*/15 * * * *' },
            timezone: { type: 'string', example: 'Europe/Rome' },
            status: { type: 'string', enum: ['ACTIVE', 'PAUSED'], example: 'ACTIVE' },
            timeoutSeconds: { type: 'integer', minimum: 1, maximum: 3600, example: 60 },
            maxRetries: { type: 'integer', minimum: 0, maximum: 10, example: 2 },
            retryBackoffSec: { type: 'integer', minimum: 1, maximum: 300, example: 15 },
            concurrencyPolicy: { type: 'string', enum: ['FORBID_OVERLAP', 'ALLOW', 'REPLACE'], example: 'FORBID_OVERLAP' },
            misfirePolicy: {
              type: 'string',
              enum: ['SKIP', 'RUN_ONCE', 'CATCH_UP'],
              default: 'SKIP',
              description: L('Behavior when scheduled runs are missed due to downtime or pause.', 'Comportamento in caso di esecuzioni saltate per fermo o pausa.'),
            },
            misfireGraceSec: {
              type: 'integer',
              minimum: 15,
              maximum: 86400,
              default: 60,
              description: L('Grace threshold in seconds before a delayed run is treated as a misfire.', 'Soglia di tolleranza in secondi prima che un ritardo sia considerato misfire.'),
            },
            holidayCalendar: {
              type: 'string',
              enum: ['none', 'IT', 'US', 'EU'],
              default: 'none',
              description: L('Optional public holiday calendar automatically excluded from scheduling.', 'Calendario festività opzionale escluso automaticamente dalla pianificazione.'),
            },
            blackoutWindows: {
              type: 'array',
              items: { $ref: '#/components/schemas/BlackoutWindow' },
              description: L('Optional custom exclusion windows (single dates, date ranges, daily/overnight hours, weekdays).', 'Finestre di esclusione personalizzate (date singole, intervalli, fasce orarie, giorni).'),
            },
            isolationMode: { type: 'string', enum: ['local', 'docker'], example: 'local' },
            targetAgentTag: { type: 'string', nullable: true, example: null },
            allowedMountIds: { type: 'array', items: { type: 'string' }, example: ['mnt_demo_exports'] },
            scriptBody: { type: 'string', example: 'echo "[CronForge] Heartbeat OK at $(date -u +%FT%TZ)"' },
            tags: { type: 'array', items: { type: 'string' }, example: ['erp', 'monitoring'] },
            secretKeys: { type: 'array', items: { type: 'string' }, example: [] },
          },
        },
        RunRecord: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'run_8a3c41e920b1' },
            jobId: { type: 'string', format: 'uuid', example: '11111111-1111-4111-8111-111111111101', description: L('Unique RFC 4122 UUID v4 identifying the job.', 'UUID v4 RFC 4122 univoco che identifica il job.') },
            jobName: { type: 'string', example: 'ERP Health & Heartbeat Check' },
            jobRuntime: { type: 'string', example: 'bash' },
            status: { type: 'string', enum: ['QUEUED', 'RUNNING', 'SUCCESS', 'FAILED', 'TIMEOUT', 'KILLED'], example: 'SUCCESS' },
            triggerType: { type: 'string', enum: ['SCHEDULED', 'MANUAL', 'API_ASYNC', 'DAG_UPSTREAM', 'DLQ_REPLAY', 'DRY_RUN'], example: 'MANUAL' },
            attempt: { type: 'integer', example: 1 },
            exitCode: { type: 'integer', nullable: true, example: 0 },
            startedAt: { type: 'string', format: 'date-time', example: '2026-12-04T10:00:00.120Z' },
            finishedAt: { type: 'string', format: 'date-time', nullable: true, example: '2026-12-04T10:00:01.480Z' },
            durationMs: { type: 'integer', nullable: true, example: 1360 },
            agentId: { type: 'string', nullable: true, example: null },
            logStorageBackend: { type: 'string', enum: ['db', 'garage'], example: 'db' },
          },
        },
        AsyncDispatchRequest: {
          type: 'object',
          properties: {
            correlationId: { type: 'string', example: 'erp-batch-20261204-01' },
            idempotencyKey: {
              type: 'string',
              example: 'idem-erp-20261204-01',
              description: L('Optional client idempotency key (can also be sent via Idempotency-Key header). Duplicate calls return 200 with X-Idempotent-Replay: true.', 'Chiave di idempotenza opzionale (inviabile anche via header Idempotency-Key). Le chiamate duplicate restituiscono 200 con X-Idempotent-Replay: true.'),
            },
            dataSchema: {
              type: 'string',
              example: 'erp.invoice.export.v1',
              description: L('Optional business payload schema identifier echoed in cronforge.result.v1 output metadata.', 'Identificativo schema payload business opzionale riportato nel contratto cronforge.result.v1.'),
            },
            resultTtlSeconds: { type: 'integer', minimum: 60, maximum: 2592000, example: 86400 },
            includeOutputInCallback: {
              type: 'boolean',
              example: false,
              description: L('Default false (Claim-Check): callbacks carry only runId + resultUrl + sha256 so consumers pull payloads through authenticated RBAC.', 'Default false (Claim-Check): il callback invia solo runId + resultUrl + sha256 così il consumer preleva il payload via API protetta.'),
            },
            callbackUrl: { type: 'string', format: 'uri', example: 'https://hooks.example.com/cronforge/done' },
            envOverrides: {
              type: 'object',
              additionalProperties: { type: 'string' },
              example: { BATCH_DATE: '2026-12-04', DRY_RUN: 'false' },
            },
          },
        },
        VersionedResultEnvelopeV1: {
          type: 'object',
          properties: {
            schemaVersion: { type: 'string', enum: ['cronforge.result.v1'], example: 'cronforge.result.v1' },
            runId: { type: 'string', example: 'run_8a3c41e920b1' },
            jobId: { type: 'string', example: 'job_1c8f02a49b11' },
            jobName: { type: 'string', example: 'Nightly ERP Export' },
            correlationId: { type: 'string', nullable: true, example: 'erp-batch-20261204-01' },
            delivery: {
              type: 'object',
              properties: {
                state: { type: 'string', enum: ['PENDING', 'READY', 'CONSUMED', 'FAILED', 'EXPIRED'], example: 'READY' },
                availableAt: { type: 'string', format: 'date-time', nullable: true },
                consumedAt: { type: 'string', format: 'date-time', nullable: true },
                consumedBy: { type: 'string', nullable: true },
                expiresAt: { type: 'string', format: 'date-time' },
                fetchCount: { type: 'integer', example: 1 },
              },
            },
            execution: {
              type: 'object',
              properties: {
                status: { type: 'string', example: 'SUCCESS' },
                exitCode: { type: 'integer', nullable: true, example: 0 },
                durationMs: { type: 'integer', nullable: true, example: 1360 },
                startedAt: { type: 'string', format: 'date-time' },
                finishedAt: { type: 'string', format: 'date-time', nullable: true },
              },
            },
            output: {
              type: 'object',
              properties: {
                format: { type: 'string', enum: ['json', 'text', 'artifact_ref', 'empty'], example: 'json' },
                dataSchema: { type: 'string', nullable: true, example: 'erp.invoice.export.v1' },
                data: { nullable: true, example: { recordsExported: 420, status: 'ok' } },
                artifacts: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      artifactId: { type: 'string', example: 'art_91f2a0c8' },
                      name: { type: 'string', example: 'invoices-2026-12-04.csv' },
                      mimeType: { type: 'string', example: 'text/csv' },
                      sizeBytes: { type: 'integer', example: 18420 },
                      sha256: { type: 'string', example: 'e3b0c44298fc1c149afbf4c8996fb924...' },
                      storage: { type: 'string', enum: ['garage_s3', 'local'], example: 'garage_s3' },
                      downloadUrl: { type: 'string', example: '/api/v1/runs/run_8a3c41e920b1/artifacts/art_91f2a0c8/download' },
                      presignedUrl: { type: 'string', nullable: true },
                      expiresAt: { type: 'string', format: 'date-time' },
                    },
                  },
                },
              },
            },
            integrity: {
              type: 'object',
              properties: {
                sha256: { type: 'string', nullable: true, example: 'a4f81c2e...' },
                redactedSecrets: { type: 'boolean', example: true },
              },
            },
          },
        },
        ArtifactUploadRequest: {
          type: 'object',
          required: ['name', 'contentBase64'],
          properties: {
            name: { type: 'string', example: 'invoices-2026-12-04.csv' },
            mimeType: { type: 'string', example: 'text/csv' },
            contentBase64: { type: 'string', example: 'aWQsYW1vdW50LGN1cnJlbmN5CjEsMTI1MC4wMCxFVVI=' },
            ttlSeconds: { type: 'integer', minimum: 60, maximum: 2592000, example: 86400 },
          },
        },
        StateTransitionRuleRequest: {
          type: 'object',
          required: ['name', 'eventType', 'actionType', 'actionConfig'],
          properties: {
            name: { type: 'string', example: 'Cleanup temp files after ERP ACK' },
            enabled: { type: 'boolean', example: true },
            eventType: {
              type: 'string',
              enum: ['run.queued', 'run.started', 'run.succeeded', 'run.failed', 'result.ready', 'result.consumed', 'result.expired', 'artifact.stored'],
              example: 'result.consumed',
            },
            jobIdFilter: { type: 'string', nullable: true, example: null },
            tagFilter: { type: 'string', nullable: true, example: 'erp' },
            condition: { type: 'object', nullable: true, example: { exitCode: 0 } },
            actionType: { type: 'string', enum: ['TRIGGER_JOB', 'WEBHOOK_PUSH', 'AUDIT_NOTE'], example: 'TRIGGER_JOB' },
            actionConfig: {
              type: 'object',
              example: { targetJobId: 'job_cleanup_01', passTriggerEnv: true },
            },
          },
        },
      },
    },
    security: [{ BearerApiKey: [] }, { SessionCookie: [] }],
    paths: {
      '/api/v1/health': {
        get: {
          summary: L('Control Plane health, DB dialect, HA leader & scheduler status', 'Salute Control Plane, dialetto DB, HA leader e stato scheduler'),
          description: L(
            'Public health probe (no authentication required). Ideal first test to confirm the Control Plane is online and inspect PostgreSQL 18 driver (PGlite or server), applied migrations, Rust/Node execution backend, HA cluster leader lease, and uptime.',
            'Endpoint pubblico di verifica salute (nessuna autenticazione richiesta). Primo test ideale per verificare che il Control Plane sia attivo e controllare driver PostgreSQL 18 (PGlite o server), migrazioni applicate, backend Rust/Node, stato leader HA e uptime.'
          ),
          tags: ['System'],
          security: [],
          responses: {
            '200': {
              description: L('Healthy control-plane telemetry snapshot', 'Snapshot stato Control Plane attivo'),
              content: {
                'application/json': {
                  example: {
                    api_version: 'v1',
                    request_id: 'req_health_01',
                    timestamp: '2026-12-04T10:15:00.000Z',
                    success: true,
                    data: {
                      status: 'healthy',
                      role: 'all',
                      dialect: 'postgres',
                      driver: 'pglite',
                      serverVersion: '18.7',
                      appliedMigrations: 2,
                      dbLatencyMs: 3,
                      executionBackend: 'node',
                      schedulerEnabled: true,
                      isClusterLeader: true,
                      clusterNodeId: 'node-local-01',
                      garageEnabled: false,
                      jetstreamConnected: false,
                      activeLocks: 0,
                      uptimeSec: 1842,
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/auth/demo-login': {
        post: {
          summary: L('1-click Demo/Dev authentication (returns live Bearer sessionToken)', 'Autenticazione rapida Demo/Dev (restituisce un Bearer sessionToken live)'),
          description: L(
            'Available in development/demo environments (`ALLOW_DEMO_LOGIN=true`). Returns a live `sessionToken` you can paste into Scalar **BearerApiKey** authentication to test all protected endpoints immediately.',
            'Disponibile in ambiente sviluppo/demo (`ALLOW_DEMO_LOGIN=true`). Restituisce un `sessionToken` live da incollare in Scalar sotto **BearerApiKey** per testare subito tutti gli endpoint protetti.'
          ),
          tags: ['Auth'],
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DemoLoginRequest' },
                examples: {
                  admin: {
                    summary: L('Platform Admin (Full Access)', 'Platform Admin (Accesso Completo)'),
                    value: { role: 'platform_admin' },
                  },
                  operator: {
                    summary: L('Job Operator (Run & Manage Jobs)', 'Job Operator (Gestione ed Esecuzione Job)'),
                    value: { role: 'job_operator' },
                  },
                  auditor: {
                    summary: L('Auditor (Read-Only + Audit Logs)', 'Auditor (Sola Lettura + Audit Log)'),
                    value: { role: 'auditor' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: L('Authenticated demo session with Bearer sessionToken and CSRF token', 'Sessione demo autenticata con Bearer sessionToken e CSRF token'),
              content: {
                'application/json': {
                  example: {
                    api_version: 'v1',
                    success: true,
                    data: {
                      user: {
                        id: 'usr_admin',
                        email: 'admin@cronforge.io',
                        fullName: 'Platform Administrator',
                        roleId: 'platform_admin',
                        roleName: 'Platform Admin',
                      },
                      csrfToken: 'csrf_example_token',
                      sessionToken: 'cf_sess_copy_this_into_scalar_bearer_auth',
                    },
                  },
                },
              },
            },
            '403': { description: L('Demo login disabled in hardened production mode', 'Demo login disabilitato in produzione') },
          },
        },
      },
      '/api/v1/auth/login': {
        post: {
          summary: L('Authenticate with email/password (+ optional TOTP MFA)', 'Autenticazione con email/password (+ TOTP MFA opzionale)'),
          tags: ['Auth'],
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/LoginRequest' },
              },
            },
          },
          responses: {
            '200': { description: L('Authenticated session with Bearer sessionToken and CSRF token', 'Sessione autenticata con token Bearer e CSRF') },
            '401': { description: L('Invalid credentials', 'Credenziali non valide') },
          },
        },
      },
      '/api/v1/auth/me': {
        get: {
          summary: L('Inspect current authenticated user, RBAC role & permissions', 'Verifica utente autenticato, ruolo RBAC e permessi attivi'),
          tags: ['Auth'],
          responses: { '200': { description: L('Current session identity and RBAC permissions', 'Identità sessione corrente e permessi RBAC') } },
        },
      },
      '/api/v1/auth/logout': {
        post: {
          summary: L('Revoke active session and clear authentication cookie', 'Revoca la sessione attiva e cancella il cookie di autenticazione'),
          tags: ['Auth'],
          responses: { '200': { description: L('Logged out', 'Disconnesso') } },
        },
      },
      '/api/v1/dashboard/summary': {
        get: {
          summary: L('Operational KPIs, 24h success rate, active runs & upcoming schedules', 'KPI operativi, tasso di successo 24h, run attivi e prossime esecuzioni'),
          description: L(
            'Single call to verify overall automation health: how many jobs are active, 24-hour execution count and success rate, currently running executions, open Dead-Letter Queue failures, recent runs, and upcoming schedules.',
            'Chiamata unica per verificare lo stato complessivo delle automazioni: quanti job sono attivi, numero di esecuzioni e percentuale di successo nelle ultime 24h, esecuzioni in corso, errori aperti in DLQ, ultimi run e prossime pianificazioni.'
          ),
          tags: ['Operations'],
          responses: {
            '200': {
              description: L('Operational KPI summary', 'Riepilogo KPI operativi'),
              content: {
                'application/json': {
                  example: {
                    api_version: 'v1',
                    success: true,
                    data: {
                      kpis: {
                        activeJobs: 6,
                        totalJobs: 8,
                        successRate24h: 96.4,
                        totalRuns24h: 28,
                        runningNow: 1,
                        openFailures: 0,
                      },
                      schedulerEnabled: true,
                      recentRuns: [
                        {
                          id: 'run_8a3c41e920b1',
                          jobId: 'job_1c8f02a49b11',
                          jobName: 'Nightly ERP Export',
                          jobRuntime: 'bash',
                          status: 'SUCCESS',
                          triggerType: 'SCHEDULED',
                          attempt: 1,
                          exitCode: 0,
                          startedAt: '2026-12-04T02:00:00.050Z',
                          finishedAt: '2026-12-04T02:00:03.410Z',
                          durationMs: 3360,
                        },
                      ],
                      upcomingJobs: [],
                      liveRuns: [],
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/events/ticket': {
        post: {
          summary: L('Issue 30-second single-use handshake ticket for SSE streams', 'Emette un ticket monouso da 30s per stream SSE live'),
          tags: ['Operations'],
          responses: { '201': { description: L('Single-use SSE ticket', 'Ticket SSE monouso') } },
        },
      },
      '/api/v1/events/stream': {
        get: {
          summary: L('Real-time Server-Sent Events stream for live run transitions', 'Stream Server-Sent Events in tempo reale per transizioni dei run'),
          tags: ['Operations'],
          responses: { '200': { description: 'text/event-stream' } },
        },
      },
      '/api/v1/runs': {
        get: {
          summary: L('Query execution history — check if, when, and how jobs executed', 'Interroga lo storico esecuzioni — verifica se, quando e come i job sono stati eseguiti'),
          description: L(
            'Returns paginated job execution records showing exact status (`SUCCESS`, `FAILED`, `RUNNING`, `TIMEOUT`, `KILLED`), timestamps (`startedAt`, `finishedAt`), `durationMs`, `exitCode`, `triggerType` (`SCHEDULED`, `MANUAL`, `API_ASYNC`, `DAG_UPSTREAM`), `attempt` count, `jobRuntime`, and remote `agentId`.',
            'Restituisce lo storico paginato delle esecuzioni con stato esatto (`SUCCESS`, `FAILED`, `RUNNING`, `TIMEOUT`, `KILLED`), timestamp (`startedAt`, `finishedAt`), durata (`durationMs`), `exitCode`, modalità di avvio (`triggerType`: `SCHEDULED`, `MANUAL`, `API_ASYNC`, `DAG_UPSTREAM`), numero tentativo (`attempt`), `jobRuntime` ed eventuale `agentId` remoto.'
          ),
          tags: ['Runs'],
          parameters: [
            {
              name: 'status',
              in: 'query',
              required: false,
              description: L('Filter by execution status', 'Filtra per stato esecuzione'),
              schema: { type: 'string', enum: ['ALL', 'QUEUED', 'RUNNING', 'SUCCESS', 'FAILED', 'TIMEOUT', 'KILLED'] },
              example: 'SUCCESS',
            },
            {
              name: 'jobId',
              in: 'query',
              required: false,
              description: L('Filter runs belonging to a specific job ID', 'Filtra i run di uno specifico job ID'),
              schema: { type: 'string' },
            },
            {
              name: 'q',
              in: 'query',
              required: false,
              description: L('Search by job name or run ID', 'Ricerca per nome job o ID esecuzione'),
              schema: { type: 'string' },
            },
            { name: 'page', in: 'query', required: false, schema: { type: 'integer', default: 1 }, example: 1 },
            { name: 'pageSize', in: 'query', required: false, schema: { type: 'integer', default: 20, maximum: 200 }, example: 20 },
          ],
          responses: {
            '200': {
              description: L('Paginated list of job runs with execution metadata', 'Elenco paginato dei run con metadati completi di esecuzione'),
              content: {
                'application/json': {
                  example: {
                    api_version: 'v1',
                    success: true,
                    data: [
                      {
                        id: 'run_8a3c41e920b1',
                        jobId: 'job_1c8f02a49b11',
                        jobName: 'ERP Health & Heartbeat Check',
                        jobRuntime: 'bash',
                        status: 'SUCCESS',
                        triggerType: 'SCHEDULED',
                        attempt: 1,
                        exitCode: 0,
                        startedAt: '2026-12-04T10:00:00.120Z',
                        finishedAt: '2026-12-04T10:00:01.480Z',
                        durationMs: 1360,
                        agentId: null,
                        logStorageBackend: 'db',
                      },
                    ],
                    meta: { page: 1, pageSize: 20, total: 14, totalPages: 1 },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/runs/{runId}/status': {
        get: {
          summary: L('Poll single run execution status, timing & exit code', 'Controlla stato, tempi ed exit code di una singola esecuzione'),
          tags: ['Runs', 'Async API'],
          parameters: [
            { name: 'runId', in: 'path', required: true, schema: { type: 'string' }, example: 'run_8a3c41e920b1' },
          ],
          responses: {
            '200': {
              description: L('Lightweight run status summary', 'Riepilogo stato esecuzione'),
            },
          },
        },
      },
      '/api/v1/runs/{runId}/logs': {
        get: {
          summary: L('Read structured stdout/stderr/system logs for a run (auto-hydrated from Garage S3)', 'Leggi i log strutturati stdout/stderr/system di un run (con hydration automatica da Garage S3)'),
          tags: ['Runs'],
          parameters: [
            { name: 'runId', in: 'path', required: true, schema: { type: 'string' }, example: 'run_8a3c41e920b1' },
            {
              name: 'full',
              in: 'query',
              required: false,
              description: L('Set `true` to hydrate complete archived logs from Deuxfleurs Garage S3 when offloaded', 'Imposta `true` per recuperare i log completi archiviati su Deuxfleurs Garage S3'),
              schema: { type: 'boolean', default: false },
            },
          ],
          responses: {
            '200': {
              description: L('Run metadata + chronological log lines', 'Metadati esecuzione + righe di log cronologiche'),
              content: {
                'application/json': {
                  example: {
                    api_version: 'v1',
                    success: true,
                    data: {
                      source: 'db',
                      logs: [
                        { id: 1, runId: 'run_8a3c41e920b1', ts: '2026-12-04T10:00:00.210Z', stream: 'stdout', line: '[CronForge] Heartbeat OK at 2026-12-04T10:00:00Z' },
                        { id: 2, runId: 'run_8a3c41e920b1', ts: '2026-12-04T10:00:01.480Z', stream: 'system', line: 'Process exited with code 0 (1360ms)' },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/runs/{runId}/kill': {
        post: {
          summary: L('Terminate an active run and its entire OS process group', 'Termina un run attivo e l\'intero process group OS'),
          tags: ['Runs'],
          parameters: [{ name: 'runId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: L('Termination signal dispatched', 'Segnale di terminazione inviato') } },
        },
      },
      '/api/v1/jobs': {
        get: {
          summary: L('List configured jobs with schedules, runtimes, status & nextRunAt', 'Elenca i job configurati con schedulazione, runtime, stato e nextRunAt'),
          tags: ['Jobs'],
          parameters: [
            { name: 'q', in: 'query', required: false, schema: { type: 'string' }, description: L('Search by job name or description', 'Cerca per nome o descrizione') },
            { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['ALL', 'ACTIVE', 'PAUSED', 'RUNNING'] } },
            { name: 'runtime', in: 'query', required: false, schema: { type: 'string', enum: ['ALL', 'bash', 'python3', 'node', 'powershell', 'http', 'native_files', 'native_sftp', 'native_email'] } },
            { name: 'page', in: 'query', required: false, schema: { type: 'integer', default: 1 } },
            { name: 'pageSize', in: 'query', required: false, schema: { type: 'integer', default: 25 } },
          ],
          responses: { '200': { description: L('Paginated list of jobs', 'Elenco paginato dei job') } },
        },
        post: {
          summary: L('Create a new versioned job (with verifiable Bash, Node & HTTP examples)', 'Crea un nuovo job versionato (con esempi verificabili Bash, Node e HTTP)'),
          tags: ['Jobs'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/JobCreateRequest' },
                examples: {
                  bashHeartbeat: {
                    summary: L('Bash — Instant Verifiable Heartbeat', 'Bash — Heartbeat Verificabile Immediato'),
                    value: {
                      name: 'Scalar Verification Heartbeat',
                      description: 'Created from Scalar API Explorer to verify live execution and logs.',
                      runtime: 'bash',
                      cronExpression: '*/15 * * * *',
                      timezone: 'Europe/Rome',
                      status: 'ACTIVE',
                      timeoutSeconds: 30,
                      maxRetries: 1,
                      retryBackoffSec: 10,
                      concurrencyPolicy: 'FORBID_OVERLAP',
                      isolationMode: 'local',
                      scriptBody: 'echo "[CronForge] Verified execution at $(date -u +%FT%TZ)"\nuname -a',
                      tags: ['scalar-demo', 'health'],
                    },
                  },
                  nodeMetrics: {
                    summary: L('Node.js — JSON Telemetry & XCom Output', 'Node.js — Telemetria JSON e Output XCom'),
                    value: {
                      name: 'Node Inventory Snapshot',
                      description: 'Emits structured metrics and XCom key-value output.',
                      runtime: 'node',
                      cronExpression: '0 * * * *',
                      timezone: 'Europe/Rome',
                      status: 'ACTIVE',
                      timeoutSeconds: 45,
                      maxRetries: 2,
                      retryBackoffSec: 15,
                      concurrencyPolicy: 'FORBID_OVERLAP',
                      misfirePolicy: 'RUN_ONCE',
                      misfireGraceSec: 120,
                      holidayCalendar: 'IT',
                      isolationMode: 'local',
                      scriptBody: 'console.log(JSON.stringify({ checkedAt: new Date().toISOString(), status: "ok", itemsProcessed: 42 }));',
                      tags: ['etl', 'node'],
                    },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: L('Job created with a unique RFC 4122 UUID v4 id and immutable version v1 recorded', 'Job creato con UUID v4 RFC 4122 univoco e versione immutabile iniziale v1 registrata') },
            '400': { description: L('Zod validation or cron syntax error', 'Errore di validazione Zod o sintassi cron') },
          },
        },
      },
      '/api/v1/jobs/{jobId}': {
        put: {
          summary: L('Update job definition and append a new immutable version snapshot', 'Aggiorna un job e salva una nuova versione immutabile'),
          tags: ['Jobs'],
          parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: L('Updated job', 'Job aggiornato') } },
        },
        delete: {
          summary: L('Delete a job and its associated schedules', 'Elimina un job e le relative schedulazioni'),
          tags: ['Jobs'],
          parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: L('Deleted', 'Eliminato') } },
        },
      },
      '/api/v1/jobs/{jobId}/run': {
        post: {
          summary: L('Trigger immediate manual or dry-run execution of a job', 'Avvia subito l\'esecuzione manuale o dry-run di un job'),
          description: L(
            'Copy any `id` from `GET /api/v1/jobs` (or from a job you just created with `POST /api/v1/jobs`) and call this endpoint to run it live. Then inspect the returned `run.id` via `GET /api/v1/runs/{runId}/logs`.',
            'Copia un `id` da `GET /api/v1/jobs` (o dal job appena creato con `POST /api/v1/jobs`) e chiama questo endpoint per eseguirlo live. Poi verifica il `run.id` restituito tramite `GET /api/v1/runs/{runId}/logs`.'
          ),
          tags: ['Jobs'],
          parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' }, example: '11111111-1111-4111-8111-111111111101' }],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                example: { dryRun: false },
              },
            },
          },
          responses: { '202': { description: L('Run queued and dispatched', 'Run accodato e avviato') } },
        },
      },
      '/api/v1/jobs/{jobId}/versions': {
        get: {
          summary: L('List immutable job version history for diff & rollback', 'Elenca lo storico delle versioni immutabili del job per diff e rollback'),
          tags: ['Jobs'],
          parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: L('Version snapshots', 'Snapshot di versione') } },
        },
      },
      '/api/v1/jobs/{jobId}/rollback': {
        post: {
          summary: L('Roll back job script and configuration to a previous snapshot', 'Ripristina script e configurazione del job a una versione precedente'),
          tags: ['Jobs'],
          parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: { '200': { description: L('Rolled back job', 'Job ripristinato') } },
        },
      },
      '/api/v1/cron/preview': {
        post: {
          summary: L('Validate a 5-field cron expression with optional holidays & blackout windows', 'Valida una cron expression a 5 campi con festività e finestre di esclusione opzionali'),
          tags: ['Jobs'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CronPreviewRequest' },
                examples: {
                  every15MinRome: {
                    summary: L('Every 15 minutes (Europe/Rome)', 'Ogni 15 minuti (Europe/Rome)'),
                    value: { expression: '*/15 * * * *', timezone: 'Europe/Rome', count: 5, holidayCalendar: 'none' },
                  },
                  businessHoursItHolidays: {
                    summary: L('Mon–Fri 08:30 skipping IT holidays + night blackout', 'Lun–Ven 08:30 saltando festivi IT + blackout notturno'),
                    value: {
                      expression: '30 8 * * 1-5',
                      timezone: 'Europe/Rome',
                      count: 5,
                      holidayCalendar: 'IT',
                      blackoutWindows: [{ id: 'blk_1', label: 'Nightly freeze', type: 'daily_window', startTime: '23:00', endTime: '02:00' }],
                    },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: L(
                'Validated cron expression, next run ISO timestamps, and skippedSamples explaining excluded dates',
                'Espressione cron validata, prossimi timestamp ISO e skippedSamples con le date escluse'
              ),
            },
          },
        },
      },
      '/metrics': {
        get: {
          summary: L('Prometheus metrics exposition (job counts, run totals, active locks, HA leader, latencies)', 'Esposizione metriche Prometheus (conteggio job, totali run, lock attivi, leader HA, latenze)'),
          description: L(
            'Returns real-time metrics in standard Prometheus text exposition format (`text/plain; version=0.0.4`), including `cronforge_jobs_total`, `cronforge_runs_total`, `cronforge_active_runs`, `cronforge_dlq_open`, `cronforge_cluster_is_leader`, and `cronforge_process_uptime_seconds`.',
            'Restituisce metriche live in formato standard Prometheus (`text/plain; version=0.0.4`), incluse `cronforge_jobs_total`, `cronforge_runs_total`, `cronforge_active_runs`, `cronforge_dlq_open`, `cronforge_cluster_is_leader` e `cronforge_process_uptime_seconds`.'
          ),
          tags: ['Observability'],
          responses: {
            '200': {
              description: L('Prometheus text exposition payload', 'Payload testuale metriche Prometheus'),
              content: {
                'text/plain': {
                  example: [
                    '# HELP cronforge_jobs_total Total configured jobs by status',
                    '# TYPE cronforge_jobs_total gauge',
                    'cronforge_jobs_total{status="ACTIVE"} 6',
                    '# HELP cronforge_runs_total Total recorded job executions by final status',
                    '# TYPE cronforge_runs_total counter',
                    'cronforge_runs_total{status="SUCCESS"} 42',
                    'cronforge_runs_total{status="FAILED"} 1',
                  ].join('\n'),
                },
              },
            },
          },
        },
      },
      '/api/v1/security/telemetry': {
        get: {
          summary: L('Inspect OpenTelemetry OTLP/HTTP tracing config and recent W3C spans', 'Verifica configurazione OpenTelemetry OTLP/HTTP e span W3C recenti'),
          tags: ['Observability'],
          responses: { '200': { description: L('Telemetry configuration and spans', 'Configurazione telemetria e span') } },
        },
      },
      '/api/v1/jobs/{jobId}/dispatch': {
        post: {
          summary: L(
            'Idempotent async job dispatch (202 Accepted) returning resultUrl & ackUrl',
            'Dispatch asincrono idempotente (202 Accepted) con resultUrl e ackUrl'
          ),
          description: L(
            'Starts a job asynchronously and registers a versioned `cronforge.result.v1` delivery record (`PENDING`). Supply `Idempotency-Key` (header or body) to safely retry without duplicating runs. Returns `resultUrl` and `ackUrl` for protected Claim-Check consumption.',
            'Avvia un job in modo asincrono e registra una busta di consegna versionata `cronforge.result.v1` in stato `PENDING`. Passa `Idempotency-Key` (header o body) per ritentare in sicurezza senza duplicare i run. Restituisce `resultUrl` e `ackUrl` per il prelievo controllato.'
          ),
          tags: ['Async API'],
          parameters: [
            { name: 'jobId', in: 'path', required: true, schema: { type: 'string' }, example: 'job_1c8f02a49b11' },
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              schema: { type: 'string' },
              example: 'idem-erp-20261204-01',
              description: L('Optional idempotency key for safe client retries', 'Chiave di idempotenza opzionale per retry sicuri del chiamante'),
            },
          ],
          requestBody: {
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AsyncDispatchRequest' },
                examples: {
                  erpBatch: {
                    summary: L('Idempotent ERP Export with Claim-Check Result', 'Export ERP Idempotente con Risultato Claim-Check'),
                    value: {
                      correlationId: 'erp-batch-20261204-01',
                      idempotencyKey: 'idem-erp-20261204-01',
                      dataSchema: 'erp.invoice.export.v1',
                      resultTtlSeconds: 86400,
                      includeOutputInCallback: false,
                      envOverrides: { BATCH_DATE: '2026-12-04' },
                    },
                  },
                },
              },
            },
          },
          responses: {
            '202': { description: L('Accepted for asynchronous execution', 'Accettato per esecuzione asincrona') },
            '200': { description: L('Idempotent replay of existing run (`X-Idempotent-Replay: true`)', 'Replay idempotente di un run esistente (`X-Idempotent-Replay: true`)') },
          },
        },
      },
      '/api/v1/runs/{runId}/result': {
        get: {
          summary: L(
            'Protected Pull of versioned cronforge.result.v1 envelope (202 PENDING · 200 READY/CONSUMED/FAILED · 410 EXPIRED)',
            'Prelievo protetto del risultato versionato cronforge.result.v1 (202 PENDING · 200 READY/CONSUMED/FAILED · 410 EXPIRED)'
          ),
          description: L(
            'Retrieves the structured, secret-redacted `cronforge.result.v1` envelope with SHA-256 integrity hash and Claim-Check artifact descriptors. Pass `?presign=true` when Garage S3 is configured to include short-lived SigV4 pre-signed download URLs.',
            'Recupera il payload strutturato `cronforge.result.v1` (con segreti oscurati, hash SHA-256 e descrittori artefatti Claim-Check). Aggiungi `?presign=true` con Garage S3 attivo per includere URL SigV4 pre-firmati a scadenza breve.'
          ),
          tags: ['Async API'],
          parameters: [
            { name: 'runId', in: 'path', required: true, schema: { type: 'string' }, example: 'run_8a3c41e920b1' },
            {
              name: 'presign',
              in: 'query',
              required: false,
              schema: { type: 'boolean', default: false },
              description: L('Include short-lived Garage S3 SigV4 pre-signed GET URLs on artifact descriptors', 'Includi URL pre-firmati SigV4 Garage S3 a scadenza breve nei descrittori artefatti'),
            },
          ],
          responses: {
            '200': {
              description: L('Versioned cronforge.result.v1 envelope (`READY`, `CONSUMED`, or `FAILED`)', 'Busta versionata cronforge.result.v1 (`READY`, `CONSUMED` o `FAILED`)'),
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/VersionedResultEnvelopeV1' },
                },
              },
            },
            '202': { description: L('Execution still running (`delivery.state = PENDING`, check `Retry-After`)', 'Esecuzione ancora in corso (`delivery.state = PENDING`, rispetta `Retry-After`)') },
            '410': { description: L('Result TTL expired (`delivery.state = EXPIRED`)', 'TTL del risultato scaduto (`delivery.state = EXPIRED`)') },
          },
        },
      },
      '/api/v1/runs/{runId}/result/ack': {
        post: {
          summary: L(
            'Acknowledge result consumption (READY → CONSUMED) and trigger downstream State-Transition Rules',
            'Conferma la presa in carico del risultato (READY → CONSUMED) e innesca eventuali regole downstream'
          ),
          description: L(
            'Marks a completed run result as `CONSUMED` (idempotent on repeated calls), writes `result.consumed` to the Transactional Outbox + Audit Log, and triggers any matching State-Transition Rules (e.g., post-consumption cleanup job or webhook push).',
            'Marca il risultato come `CONSUMED` (idempotente se richiamato), registra `result.consumed` nel Transactional Outbox e nell\'Audit Log, e attiva eventuali regole di transizione stato configurate (es. job di pulizia o notifica webhook).'
          ),
          tags: ['Async API'],
          parameters: [{ name: 'runId', in: 'path', required: true, schema: { type: 'string' }, example: 'run_8a3c41e920b1' }],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                example: { note: 'Ingested by ERP Billing Worker #2' },
              },
            },
          },
          responses: {
            '200': { description: L('Result acknowledged (`CONSUMED`)', 'Risultato confermato (`CONSUMED`)') },
            '409': { description: L('Result is still `PENDING` and cannot be acknowledged yet', 'Risultato ancora `PENDING`, impossibile confermare') },
            '410': { description: L('Result TTL has expired', 'TTL risultato scaduto') },
          },
        },
      },
      '/api/v1/async/results/by-correlation/{correlationId}': {
        get: {
          summary: L('Lookup latest cronforge.result.v1 envelope by external business correlationId', 'Recupera l\'ultimo risultato cronforge.result.v1 tramite correlationId business'),
          tags: ['Async API'],
          parameters: [
            { name: 'correlationId', in: 'path', required: true, schema: { type: 'string' }, example: 'erp-batch-20261204-01' },
            { name: 'presign', in: 'query', required: false, schema: { type: 'boolean', default: false } },
          ],
          responses: {
            '200': { description: L('Resolved cronforge.result.v1 envelope', 'Busta cronforge.result.v1 trovata') },
            '202': { description: L('Run still in progress (`PENDING`)', 'Run ancora in esecuzione (`PENDING`)') },
            '404': { description: L('Unknown correlationId', 'correlationId non trovato') },
          },
        },
      },
      '/api/v1/runs/{runId}/artifacts': {
        get: {
          summary: L('List Claim-Check artifact descriptors for a run (Garage S3 or local store)', 'Elenca i descrittori artefatti Claim-Check di un run (Garage S3 o store locale)'),
          tags: ['Async API'],
          parameters: [
            { name: 'runId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'presign', in: 'query', required: false, schema: { type: 'boolean', default: false } },
          ],
          responses: { '200': { description: L('Artifact descriptor list with SHA-256 checksums', 'Elenco descrittori artefatti con checksum SHA-256') } },
        },
        post: {
          summary: L('Attach a binary/file artifact to a run (stored in Garage S3 when enabled, SHA-256 verified)', 'Allega un artefatto file/binario a un run (salvato su Garage S3 se attivo, verificato SHA-256)'),
          tags: ['Async API'],
          parameters: [{ name: 'runId', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ArtifactUploadRequest' },
              },
            },
          },
          responses: { '201': { description: L('Artifact stored and descriptor returned', 'Artefatto salvato e descrittore restituito') } },
        },
      },
      '/api/v1/runs/{runId}/artifacts/{artifactId}/download': {
        get: {
          summary: L(
            'Controlled Claim-Check artifact download (audited stream or short-lived Garage S3 SigV4 presigned URL)',
            'Prelievo controllato dell\'artefatto Claim-Check (stream auditato oppure URL pre-firmato SigV4 Garage S3)'
          ),
          description: L(
            'Enforces RBAC (`runs:read`), verifies artifact TTL, writes an immutable `ARTIFACT_DOWNLOADED` audit entry, and either streams bytes with `X-Artifact-Sha256` (default) or returns a short-lived AWS SigV4 pre-signed Garage S3 URL (`?mode=presign`) without ever exposing S3 credentials.',
            'Applica RBAC (`runs:read`), verifica la scadenza TTL, registra `ARTIFACT_DOWNLOADED` nell\'Audit Log immutabile e restituisce i byte con header `X-Artifact-Sha256` (default) oppure un URL pre-firmato SigV4 Garage S3 a scadenza breve (`?mode=presign`) senza esporre credenziali S3.'
          ),
          tags: ['Async API'],
          parameters: [
            { name: 'runId', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'artifactId', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'mode',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['stream', 'presign'], default: 'stream' },
              description: L('`stream` returns audited bytes; `presign` returns a short-lived Garage S3 SigV4 pre-signed GET URL', '`stream` restituisce i byte auditati; `presign` restituisce un URL pre-firmato SigV4 Garage S3'),
            },
          ],
          responses: {
            '200': { description: L('Artifact bytes (with `X-Artifact-Sha256`) or JSON pre-signed URL descriptor', 'Byte artefatto (con `X-Artifact-Sha256`) oppure JSON con URL pre-firmato') },
            '410': { description: L('Artifact TTL expired', 'TTL artefatto scaduto') },
          },
        },
      },
      '/api/v1/events/outbox': {
        get: {
          summary: L(
            'Inspect Transactional Outbox events & Pluggable EventSink status (NATS JetStream native + Kafka zero-dependency adapter)',
            'Ispeziona gli eventi nel Transactional Outbox e lo stato degli EventSink pluggabili (NATS JetStream nativo + adapter Kafka zero-dipendenze)'
          ),
          tags: ['Events & Outbox'],
          parameters: [
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', default: 50, maximum: 200 } },
            {
              name: 'eventType',
              in: 'query',
              required: false,
              schema: { type: 'string', enum: ['run.queued', 'run.started', 'run.succeeded', 'run.failed', 'result.ready', 'result.consumed', 'result.expired', 'artifact.stored'] },
            },
          ],
          responses: {
            '200': {
              description: L('Active EventSink topology and recent Transactional Outbox events', 'Topologia EventSink attiva ed eventi recenti nel Transactional Outbox'),
              content: {
                'application/json': {
                  example: {
                    api_version: 'v1',
                    success: true,
                    data: {
                      sinks: [
                        { name: 'nats-jetstream', enabled: false, hardDependency: false, transport: 'nats-jetstream', detail: 'Native NATS JetStream mesh (connect via NATS_URL)' },
                        { name: 'kafka-adapter', enabled: false, hardDependency: false, transport: 'kafka-rest-proxy', detail: 'Zero-hard-dependency Kafka/Redpanda adapter (set KAFKA_REST_PROXY_URL)' },
                      ],
                      events: [
                        {
                          id: 'evt_8f2a10c9',
                          eventType: 'result.ready',
                          aggregateType: 'job_run',
                          aggregateId: 'run_8a3c41e920b1',
                          status: 'PUBLISHED',
                          createdAt: '2026-12-04T10:00:01.500Z',
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/events/rules': {
        get: {
          summary: L('List event-driven State-Transition Rules', 'Elenca le regole reattive di transizione stato'),
          tags: ['Events & Outbox'],
          responses: { '200': { description: L('Configured state-transition rules', 'Regole di transizione stato configurate') } },
        },
        post: {
          summary: L(
            'Create an event-driven State-Transition Rule (TRIGGER_JOB, WEBHOOK_PUSH, or AUDIT_NOTE)',
            'Crea una regola reattiva su cambio di stato (TRIGGER_JOB, WEBHOOK_PUSH o AUDIT_NOTE)'
          ),
          tags: ['Events & Outbox'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/StateTransitionRuleRequest' },
                examples: {
                  postAckCleanup: {
                    summary: L('Run cleanup job when external consumer ACKs result', 'Avvia job di pulizia dopo ACK del consumer esterno'),
                    value: {
                      name: 'Post-ACK Staging Cleanup',
                      enabled: true,
                      eventType: 'result.consumed',
                      tagFilter: 'erp',
                      actionType: 'TRIGGER_JOB',
                      actionConfig: { targetJobId: 'job_cleanup_01', passTriggerEnv: true },
                    },
                  },
                  auditNoteOnReady: {
                    summary: L('Record immutable audit note whenever a result becomes READY', 'Registra nota immutabile di audit quando un risultato diventa READY'),
                    value: {
                      name: 'Compliance Note on Result Ready',
                      enabled: true,
                      eventType: 'result.ready',
                      actionType: 'AUDIT_NOTE',
                      actionConfig: { message: 'Verified cronforge.result.v1 envelope ready for external pull' },
                    },
                  },
                },
              },
            },
          },
          responses: { '201': { description: L('Rule created', 'Regola creata') } },
        },
      },
      '/api/v1/events/rules/{ruleId}': {
        delete: {
          summary: L('Delete a State-Transition Rule', 'Elimina una regola di transizione stato'),
          tags: ['Events & Outbox'],
          parameters: [{ name: 'ruleId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: L('Rule deleted', 'Regola eliminata') } },
        },
      },
      '/api/v1/dag/graph': {
        get: {
          summary: L('Retrieve workflow DAG nodes, dependency edges & recent workflow runs', 'Recupera nodi DAG, archi di dipendenza e workflow run recenti'),
          tags: ['DAG'],
          responses: { '200': { description: L('DAG graph snapshot', 'Snapshot grafo DAG') } },
        },
      },
      '/api/v1/dag/dependencies': {
        post: {
          summary: L('Add a DAG parent-child dependency edge with automatic cycle detection', 'Aggiunge una dipendenza DAG padre-figlio con rilevamento automatico dei cicli'),
          tags: ['DAG'],
          responses: { '201': { description: L('Dependency created', 'Dipendenza creata') } },
        },
      },
      '/api/v1/workflows/{workflowRunId}/xcom': {
        get: {
          summary: L('List typed XCom outputs shared across a DAG workflow run', 'Elenca gli output XCom tipizzati scambiati in un workflow DAG'),
          tags: ['DAG'],
          parameters: [{ name: 'workflowRunId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: L('XCom key-value entries', 'Voci chiave-valore XCom') } },
        },
      },
      '/api/v1/dlq': {
        get: {
          summary: L('List Dead-Letter Queue failed executions awaiting inspection or replay', 'Elenca le esecuzioni fallite in Dead-Letter Queue pronte per analisi o replay'),
          tags: ['DLQ'],
          responses: { '200': { description: L('DLQ entries', 'Voci DLQ') } },
        },
      },
      '/api/v1/dlq/{dlqId}/replay': {
        post: {
          summary: L('Replay a failed run with optional environment overrides', 'Riesegue un run fallito con eventuali override di ambiente'),
          tags: ['DLQ'],
          parameters: [{ name: 'dlqId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '202': { description: L('Replay triggered', 'Replay avviato') } },
        },
      },
      '/api/v1/connectors/test': {
        post: {
          summary: L('Non-blocking connection test for NAS mounts, SFTP & SMTP (enforces secrets:read)', 'Test connessione non bloccante per mount NAS, SFTP e SMTP (richiede secrets:read)'),
          tags: ['Connectors'],
          responses: {
            '200': { description: L('Redacted connection test result with latency', 'Esito test connessione oscurato con latenza') },
            '403': { description: L('Missing secrets:read permission', 'Permesso secrets:read mancante') },
          },
        },
      },
      '/api/v1/secrets': {
        get: { summary: L('List Vault secret metadata (never returns plaintext)', 'Elenca i metadati dei segreti nel Vault (mai in chiaro)'), tags: ['Vault'], responses: { '200': { description: L('Secret metadata', 'Metadati segreti') } } },
        post: { summary: L('Store or update an AES-256-GCM encrypted secret', 'Salva o aggiorna un segreto cifrato AES-256-GCM'), tags: ['Vault'], responses: { '201': { description: L('Secret stored', 'Segreto salvato') } } },
      },
      '/api/v1/security/kms/rotate': {
        post: { summary: L('Atomically rotate KMS master key version and re-encrypt all Vault secrets zero-downtime', 'Ruota atomicamente la chiave master KMS e ricifra il Vault a zero-downtime'), tags: ['Vault'], responses: { '200': { description: L('Rotation summary', 'Riepilogo rotazione') } } },
      },
      '/api/v1/webhooks': {
        get: { summary: L('List configured HMAC-SHA256 webhooks', 'Elenca i webhook HMAC-SHA256 configurati'), tags: ['Webhooks'], responses: { '200': { description: L('Webhooks list', 'Elenco webhook') } } },
        post: { summary: L('Create a webhook subscription (SSRF-guarded)', 'Crea una sottoscrizione webhook (protetta da SSRF)'), tags: ['Webhooks'], responses: { '201': { description: L('Webhook created', 'Webhook creato') } } },
      },
      '/api/v1/api-keys': {
        get: { summary: L('List active and revoked scoped API keys', 'Elenca le API key attive e revocate'), tags: ['API Keys'], responses: { '200': { description: L('API key metadata', 'Metadati API key') } } },
        post: { summary: L('Issue a scoped API key (plaintext returned once)', 'Emette una API key con scope (valore in chiaro mostrato una sola volta)'), tags: ['API Keys'], responses: { '201': { description: L('Created API key', 'API key creata') } } },
      },
      '/api/v1/users': {
        get: { summary: L('List Control Plane users and assigned RBAC roles', 'Elenca gli utenti del Control Plane e i ruoli RBAC assegnati'), tags: ['RBAC'], responses: { '200': { description: L('Users list', 'Elenco utenti') } } },
        post: { summary: L('Create a new user with scrypt-hashed credentials', 'Crea un nuovo utente con password hashata scrypt'), tags: ['RBAC'], responses: { '201': { description: L('Created user', 'Utente creato') } } },
      },
      '/api/v1/roles': {
        get: { summary: L('List all RBAC roles and fine-grained permissions', 'Elenca tutti i ruoli RBAC e i permessi granulari'), tags: ['RBAC'], responses: { '200': { description: L('Roles matrix', 'Matrice ruoli') } } },
        post: { summary: L('Create a custom RBAC role', 'Crea un ruolo RBAC personalizzato'), tags: ['RBAC'], responses: { '201': { description: L('Created role', 'Ruolo creato') } } },
      },
      '/api/v1/agents': {
        get: { summary: L('List registered Remote Agents, heartbeat health, tags & mTLS status', 'Elenca i Remote Agent registrati, heartbeat, tag e stato mTLS'), tags: ['Fleet'], responses: { '200': { description: L('Agents list', 'Elenco agenti') } } },
      },
      '/api/v1/agents/enroll': {
        post: { summary: L('Enroll a Remote Agent using a single-use enrollment token (rate-limited)', 'Registra un Remote Agent con token monouso (rate-limited)'), tags: ['Fleet'], security: [], responses: { '201': { description: L('Enrolled agent credentials', 'Credenziali agente registrato') }, '429': { description: L('Rate limit exceeded', 'Limite richieste superato') } } },
      },
      '/api/v1/security/agent-releases': {
        get: { summary: L('List Ed25519-signed Remote Agent release manifests', 'Elenca i manifest di release Remote Agent firmati Ed25519'), tags: ['Fleet'], responses: { '200': { description: L('Release manifests', 'Manifest di release') } } },
        post: { summary: L('Publish a new Ed25519-signed Remote Agent release manifest', 'Pubblica un nuovo manifest di release firmato Ed25519'), tags: ['Fleet'], responses: { '201': { description: L('Published manifest', 'Manifest pubblicato') } } },
      },
      '/api/v1/security/cluster': {
        get: { summary: L('Inspect HA leader election lease, PostgreSQL bridge & concurrency locks', 'Ispeziona leader lease HA, bridge PostgreSQL e lock di concorrenza'), tags: ['High-Scale'], responses: { '200': { description: L('Cluster status', 'Stato cluster') } } },
      },
      '/api/v1/security/garage': {
        get: { summary: L('Inspect Deuxfleurs Garage S3 log offload configuration', 'Ispeziona configurazione offload log Deuxfleurs Garage S3'), tags: ['High-Scale'], responses: { '200': { description: L('Garage S3 config', 'Configurazione Garage S3') } } },
        put: { summary: L('Update Garage S3 offload endpoint and thresholds (SSRF protected)', 'Aggiorna endpoint e soglie Garage S3 (protetto da SSRF)'), tags: ['High-Scale'], responses: { '200': { description: L('Updated config', 'Configurazione aggiornata') } } },
      },
      '/api/v1/security/jetstream': {
        get: { summary: L('Inspect NATS JetStream durable stream and consumer topology', 'Ispeziona stream persistenti e consumer NATS JetStream'), tags: ['High-Scale'], responses: { '200': { description: L('JetStream status', 'Stato JetStream') } } },
      },
      '/api/v1/security/migrations': {
        get: { summary: L('Inspect applied PostgreSQL 18 schema migrations and SHA-256 checksums', 'Ispeziona migrazioni PostgreSQL 18 applicate e checksum SHA-256'), tags: ['High-Scale'], responses: { '200': { description: L('Migration report', 'Report migrazioni') } } },
      },
      '/api/v1/security/backups': {
        post: { summary: L('Create an AES-256-GCM encrypted point-in-time snapshot with SHA-256 checksum', 'Crea uno snapshot cifrato AES-256-GCM con checksum SHA-256'), tags: ['Governance'], responses: { '201': { description: L('Encrypted snapshot metadata', 'Metadati snapshot cifrato') } } },
      },
      '/api/v1/audit': {
        get: { summary: L('Query paginated tamper-evident Audit Log entries', 'Interroga lo storico paginato dell\'Audit Log antimanomissione'), tags: ['Governance'], responses: { '200': { description: L('Audit entries', 'Voci audit') } } },
      },
      '/api/v1/audit/verify': {
        get: { summary: L('Cryptographically verify the entire SHA-256 audit hash chain and Merkle batches', 'Verifica crittograficamente l\'intera catena hash SHA-256 e i batch Merkle'), tags: ['Governance'], responses: { '200': { description: L('Chain verification result', 'Esito verifica catena') } } },
      },
    },
  };
}

export interface ScalarHtmlOptions {
  locale?: ApiDocsLocale;
  specUrlEn?: string;
  specUrlIt?: string;
  docsHomeUrl?: string;
  appHomeUrl?: string;
  isStatic?: boolean;
}

export function renderScalarDocsHtml(options: ScalarHtmlOptions = {}): string {
  const locale: ApiDocsLocale = options.locale === 'it' ? 'it' : 'en';
  const specUrlEn = options.specUrlEn ?? '/api/v1/openapi.json?lang=en';
  const specUrlIt = options.specUrlIt ?? '/api/v1/openapi.json?lang=it';
  const activeSpecUrl = locale === 'it' ? specUrlIt : specUrlEn;
  const docsHomeUrl = options.docsHomeUrl ?? (locale === 'it' ? '/docs/it/' : '/docs/');
  const appHomeUrl = options.appHomeUrl ?? '/';
  const isStatic = Boolean(options.isStatic);

  const scalarConfig = JSON.stringify({
    theme: 'deepSpace',
    darkMode: true,
    layout: 'modern',
    hideDownloadButton: false,
    metaData: {
      title: locale === 'it' ? 'CronForge — Documentazione API' : 'CronForge — API Reference',
    },
  }).replace(/"/g, '&quot;');

  const title = locale === 'it' ? 'CronForge — Documentazione API' : 'CronForge — API Reference';

  const docsLabel = locale === 'it' ? 'Documentazione' : 'Documentation';
  const appLabel = locale === 'it' ? 'Apri app' : 'Open app';
  const downloadLabel = 'OpenAPI JSON';

  const enHref = isStatic ? '?lang=en' : '/api/docs?lang=en';
  const itHref = isStatic ? '?lang=it' : '/api/docs?lang=it';

  return `<!doctype html>
<html lang="${locale}" class="dark">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <style>
      :root {
        --scalar-background-1: #0f141a;
        --scalar-background-2: #161d26;
        --scalar-background-3: #1e2733;
        --scalar-color-accent: #3b82f6;
        --scalar-border-color: #293545;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        background: #0f141a;
        color: #e2e8f0;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      .cf-scalar-bar {
        position: sticky;
        top: 0;
        z-index: 1000;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 0.65rem 1.25rem;
        background: #111822;
        border-bottom: 1px solid #293545;
      }
      .cf-scalar-brand {
        display: flex;
        align-items: center;
        font-size: 0.92rem;
        font-weight: 700;
        color: #f8fafc;
        letter-spacing: -0.01em;
        white-space: nowrap;
      }
      .cf-scalar-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
      }
      .cf-scalar-link {
        color: #cbd5e1;
        text-decoration: none;
        font-size: 0.8rem;
        font-weight: 600;
        padding: 0.34rem 0.72rem;
        border-radius: 6px;
        border: 1px solid #293545;
        background: #161d26;
        white-space: nowrap;
        transition: border-color 0.15s, color 0.15s;
      }
      .cf-scalar-link:hover {
        border-color: #3b82f6;
        color: #ffffff;
      }
      .cf-lang-switch {
        display: inline-flex;
        border: 1px solid #293545;
        border-radius: 6px;
        overflow: hidden;
        background: #0f141a;
      }
      .cf-lang-btn {
        padding: 0.34rem 0.68rem;
        font-size: 0.78rem;
        font-weight: 700;
        color: #94a3b8;
        text-decoration: none;
        cursor: pointer;
        white-space: nowrap;
      }
      .cf-lang-btn.active {
        background: #2563eb;
        color: #ffffff;
      }
    </style>
  </head>
  <body>
    <header class="cf-scalar-bar">
      <div class="cf-scalar-brand" translate="no">CronForge API</div>
      <div class="cf-scalar-actions">
        <div class="cf-lang-switch notranslate" translate="no" role="group" aria-label="Language selector">
          <a id="lang-en" class="cf-lang-btn ${locale === 'en' ? 'active' : ''}" href="${enHref}" translate="no">EN</a>
          <a id="lang-it" class="cf-lang-btn ${locale === 'it' ? 'active' : ''}" href="${itHref}" translate="no">IT</a>
        </div>
        <a id="download-spec" class="cf-scalar-link" href="${activeSpecUrl}" target="_blank" rel="noreferrer">${downloadLabel}</a>
        <a class="cf-scalar-link" href="${docsHomeUrl}">${docsLabel}</a>
        ${!isStatic ? `<a class="cf-scalar-link" href="${appHomeUrl}">${appLabel}</a>` : ''}
      </div>
    </header>
    <div id="scalar-mount"></div>
    <script>
      (function () {
        var isStatic = ${isStatic ? 'true' : 'false'};
        var params = new URLSearchParams(window.location.search);
        var urlLang = (params.get('lang') || '').toLowerCase();
        var activeLang = isStatic ? (urlLang === 'it' ? 'it' : '${locale}') : '${locale}';
        var specUrl = activeLang === 'it' ? '${specUrlIt}' : '${specUrlEn}';
        if (isStatic) {
          document.getElementById('lang-en').classList.toggle('active', activeLang !== 'it');
          document.getElementById('lang-it').classList.toggle('active', activeLang === 'it');
          document.getElementById('download-spec').setAttribute('href', specUrl);
        }
        var refScript = document.createElement('script');
        refScript.id = 'api-reference';
        refScript.setAttribute('data-url', specUrl);
        refScript.setAttribute('data-configuration', "${scalarConfig}");
        document.getElementById('scalar-mount').appendChild(refScript);
        var scalarJs = document.createElement('script');
        scalarJs.src = 'https://cdn.jsdelivr.net/npm/@scalar/api-reference';
        document.body.appendChild(scalarJs);
      })();
    </script>
  </body>
</html>`;
}
