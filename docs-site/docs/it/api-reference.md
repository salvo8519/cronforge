# Documentazione API (Scalar OpenAPI 3.1)

**Integra ERP, gestionali aziendali e pipeline CI/CD con CronForge tramite endpoint REST versionati, sicuri e verificabili.**

CronForge include un **Explorer Scalar OpenAPI 3.1 bilingue (`EN` / `IT`)** con esempi di richiesta e risposta pronti al test, pensato per consentire a integratori, sviluppatori e auditor di verificare dal vivo ogni automazione, esecuzione, log e metrica.

<div class="cf-cta-row">
  <a href="/api/docs?lang=it" target="_blank" rel="noreferrer" class="cf-btn cf-btn-primary">Apri Scalar Live (Testa le Chiamate dal Vivo) ↗</a>
  <a href="../scalar.html?lang=it" target="_blank" rel="noreferrer" class="cf-btn cf-btn-secondary">Scalar Statico a Schermo Intero (EN / IT) ↗</a>
  <a href="../openapi/cronforge-openapi.it.json" target="_blank" rel="noreferrer" class="cf-btn cf-btn-secondary">Scarica OpenAPI 3.1 JSON (IT)</a>
</div>

## Cosa Puoi Verificare e Testare in Scalar

| Scenario di Verifica | Endpoint | Cosa Restituisce |
|---|---|---|
| **1. Stato Sistema (Senza Auth)** | `GET /api/v1/health` | Verifica salute del Control Plane, dialetto SQLite/PostgreSQL, backend Rust/Node, stato leader HA e uptime. |
| **2. Autenticazione Rapida Demo** | `POST /api/v1/auth/demo-login` | Invia `{ "role": "platform_admin" }` per ottenere un `sessionToken` live da inserire in Scalar sotto `BearerApiKey`. |
| **3. KPI Operativi Globali** | `GET /api/v1/dashboard/summary` | Job attivi, numero esecuzioni e percentuale di successo ultime 24h, run in corso, errori aperti in DLQ e prossime schedulazioni. |
| **4. Se, Quando e Come i Job Sono Stati Eseguiti** | `GET /api/v1/runs` | Storico paginato delle esecuzioni con `status`, `startedAt`, `finishedAt`, `durationMs`, `exitCode`, `triggerType`, `attempt`, `jobRuntime` e `agentId` remoto. |
| **5. Output e Log di Esecuzione** | `GET /api/v1/runs/{runId}/logs` | Righe strutturate cronologiche `stdout`, `stderr` e `system` (con hydration automatica da Garage S3 se archiviati). |
| **6. Crea ed Esegui un Job Live** | `POST /api/v1/jobs` → `POST /api/v1/jobs/{jobId}/run` | Esempi precompilati Bash e Node.js pronti da avviare on-demand e verificare subito su `/api/v1/runs`. |
| **7. Anteprima Schedulazione Cron** | `POST /api/v1/cron/preview` | Valida qualsiasi cron expression a 5 campi e calcola i prossimi timestamp di esecuzione in `Europe/Rome` o `UTC`. |
| **8. Metriche Prometheus** | `GET /metrics` | Esposizione testuale Prometheus live (`cronforge_jobs_total`, `cronforge_runs_total`, `cronforge_active_runs`, `cronforge_cluster_is_leader`). |

## Anteprima Scalar Integrata (Cambio Lingua EN / IT nella Barra in Alto)

<iframe src="../scalar.html?lang=it" title="CronForge Scalar OpenAPI 3.1 Explorer (IT)" class="cf-scalar-frame"></iframe>
