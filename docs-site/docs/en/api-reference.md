# Interactive API Reference (Scalar OpenAPI 3.1)

**Integrate ERPs, business applications, and CI/CD pipelines directly with CronForge using versioned, auditable REST endpoints.**

CronForge provides a **bilingual (`EN` / `IT`) Scalar OpenAPI 3.1 Explorer** with verifiable request and response examples so business integrators, engineers, and auditors can inspect and test every automation workflow directly.

<div class="cf-cta-row">
  <a href="/api/docs?lang=en" target="_blank" rel="noreferrer" class="cf-btn cf-btn-primary">Open Live Scalar Explorer (Try Requests Live) ↗</a>
  <a href="../scalar.html?lang=en" target="_blank" rel="noreferrer" class="cf-btn cf-btn-secondary">Full-Screen Static Scalar (EN / IT) ↗</a>
  <a href="../openapi/cronforge-openapi.en.json" target="_blank" rel="noreferrer" class="cf-btn cf-btn-secondary">Download OpenAPI 3.1 JSON</a>
</div>

## What You Can Verify & Test in Scalar

| Verification Scenario | Endpoint | What It Shows |
|---|---|---|
| **1. System Readiness (No Auth)** | `GET /api/v1/health` | Confirms Control Plane health, SQLite/PostgreSQL dialect, Rust/Node backend, HA leader lease, and uptime. |
| **2. 1-Click Demo Auth** | `POST /api/v1/auth/demo-login` | Send `{ "role": "platform_admin" }` to receive a live `sessionToken` for Scalar's `BearerApiKey` auth. |
| **3. Overall Automation KPIs** | `GET /api/v1/dashboard/summary` | Active jobs, 24h execution count & success rate, currently running executions, open DLQ failures, upcoming schedules. |
| **4. If, When & How Jobs Executed** | `GET /api/v1/runs` | Paginated execution history with `status`, `startedAt`, `finishedAt`, `durationMs`, `exitCode`, `triggerType`, `attempt`, `jobRuntime`, and remote `agentId`. |
| **5. Execution Output & Logs** | `GET /api/v1/runs/{runId}/logs` | Structured chronological `stdout`, `stderr`, and `system` lines (auto-hydrated from Garage S3 when archived). |
| **6. Create & Run a Job Live** | `POST /api/v1/jobs` → `POST /api/v1/jobs/{jobId}/run` | Pre-filled Bash & Node.js examples ready to execute on demand and verify immediately in `/api/v1/runs`. |
| **7. Cron Schedule Preview** | `POST /api/v1/cron/preview` | Validates any 5-field cron expression and returns the next execution timestamps in `Europe/Rome` or `UTC`. |
| **8. Prometheus Metrics** | `GET /metrics` | Live Prometheus text exposition (`cronforge_jobs_total`, `cronforge_runs_total`, `cronforge_active_runs`, `cronforge_cluster_is_leader`). |

## Embedded Scalar Preview (Switch EN / IT Inside Toolbar)

<iframe src="../scalar.html?lang=en" title="CronForge Scalar OpenAPI 3.1 Explorer" class="cf-scalar-frame"></iframe>
