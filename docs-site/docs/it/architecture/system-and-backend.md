# Approfondimento su Architettura di Sistema e Backend

CronForge è progettato come un **control plane distribuito modulare e scomponibile per ruoli**. La stessa codebase TypeScript funziona sia come appliance singola zero-config (`CRONFORGE_ROLE=all`) sia come microservizi scalati orizzontalmente (`api`, `scheduler`, `worker`).

## Topologia ad Alto Livello

```mermaid
flowchart TB
  subgraph Client["UI Control Plane e Consumer API"]
    UI["React 19 + Tailwind CSS 4<br/>Canvas DAG · SSE Live · Matrice RBAC"]
    CLI["CI/CD e Integrazioni Esterne<br/>API Key Scoped · OIDC SSO · Scalar OpenAPI 3.1"]
  end

  subgraph CP["Control Plane Express (server/platform.ts + server/routes/*)"]
    AUTH["Middleware AuthN / AuthZ<br/>Sessioni · CSRF · TOTP MFA · RBAC · Rate Limiter"]
    API["Router REST e SSE Modulari<br/>Jobs · Runs · DAG · Vault · Agents · Security · Audit"]
    SCHED["Scheduler HA e Motore DAG<br/>Leader Lease · Lock Concorrenza · XCom · DLQ"]
  end

  subgraph Data["Persistenza, Segreti e Storage"]
    DB[("Dialetto Unico PostgreSQL 18<br/>PGlite 0.5.17 (Locale) / PostgreSQL 18 HA (cf_app)")]
    KMS["Vault e KMS Envelope<br/>AES-256-GCM + Rotazione HKDF-SHA256"]
    S3[("Deuxfleurs Garage S3<br/>Offload Log e XCom via SigV4")]
  end

  subgraph Execution["Livello di Esecuzione"]
    LOCAL["Executor Locale<br/>Shell · Node · Python · HTTP · Docker/Podman · SFTP/SMTP/Archive"]
    RUST["Rust Runner Nativo (rust-runner/)<br/>Unix PGID / Windows Job Objects"]
    BUS["Trasporto Agenti Adattivo<br/>HTTPS SSE / NATS JetStream"]
    AGENTS["Remote Agent On-Prem / LAN<br/>Pinning mTLS · Release Firmate Ed25519"]
  end

  subgraph Obs["Osservabilità e Compliance"]
    PROM["Prometheus /metrics (Protetto da Bearer)"]
    OTEL["Tracing OpenTelemetry OTLP"]
    AUDIT["Audit Log Hash-Chained SHA-256 + Merkle"]
  end

  UI --> AUTH
  CLI --> AUTH
  AUTH --> API
  API --> DB
  API --> KMS
  API --> S3
  API --> AUDIT
  SCHED --> DB
  SCHED --> LOCAL
  LOCAL --> RUST
  SCHED --> BUS
  BUS --> AGENTS
  API --> PROM
  SCHED --> OTEL
```

## Modularizzazione del Backend

| Sottosistema | Percorso | Responsabilità |
|---|---|---|
| **Bootstrap Control Plane** | `server/platform.ts` | Avvio per ruolo (`api`, `scheduler`, `worker`, `all`), header di sicurezza, enforcement sessioni/CSRF, shutdown controllato e montaggio router modulari. |
| **Router di Dominio** | `server/routes/*.ts` | Router dedicati per Jobs & Runs, DAG & XCom, Vault & KMS, Remote Agent, Sicurezza/Audit/Backup, Cluster HA e Osservabilità. |
| **Persistenza PostgreSQL 18** | `server/db/schema/*`, `server/db/migrations/*`, `server/db/repositories/*` | Layer dati unificato Drizzle ORM (`pg-core`) su **PGlite 0.5.17** (PG 18.7) in locale e **PostgreSQL 18** in HA, con migrazioni SHA-256 protette da advisory lock e ruolo runtime `cf_app` a privilegi minimi. |
| **Motore di Esecuzione** | `server/executor.ts`, `server/nativeConnectors.ts` | Esecutore multi-runtime, policy di concorrenza (`FORBID_OVERLAP`, `ALLOW`, `REPLACE`), gestione timeout, protezione redirect e connettori nativi zero-shell (`SFTP`, `SMTP`, `ZIP/TAR.GZ`). |
| **Offload e Bus High-Scale** | `server/jetstream.ts`, `server/garageStorage.ts`, `server/logBatcher.ts` | Dispatch persistente su NATS JetStream e fan-out SSE multi-pod, offload S3 SigV4 verso Deuxfleurs Garage e ingestione batch dei log (`RunLogBatcher`). |
| **OpenAPI Bilingue e Scalar** | `server/openapi.ts` | Generatore programmatico bilingue (`EN`/`IT`) OpenAPI 3.1 e renderer Dark Enterprise Scalar servito live su `/api/docs` ed esportato staticamente nel portale di documentazione. |

## Ciclo di Vita di Esecuzione e Orchestrazione DAG

```mermaid
sequenceDiagram
  participant S as Scheduler HA (Leader)
  participant DB as PostgreSQL 18 (PGlite / Server)
  participant B as Executor Locale / NATS JetStream
  participant W as Worker / Remote Agent (Rust Runner)
  participant L as RunLogBatcher e Garage S3

  S->>DB: Acquisisce Leader Lease + Valuta Cron e Dipendenze DAG Upstream
  S->>DB: Crea Run (status: QUEUED) + Risolve Segreti Vault e Input XCom
  S->>B: Invia Execution Envelope (Token Callback HKDF + Timeout)
  B->>W: Acquisisce Lease e Avvia Process Group (Unix PGID / Win Job Object)
  W-->>L: Streaming Chunk stdout/stderr + Emissione Payload XCom Tipizzati
  L->>DB: Flush Batch (Zero Righe Perse) + Offload Opzionale su Garage S3
  W->>DB: Finalizza Stato Run (SUCCESS / FAILED / TIMEOUT)
  alt Esistono Nodi DAG Downstream
    S->>DB: Attiva Nodi Downstream (on_success / on_failure / always)
  else Retry Esauriti
    S->>DB: Accoda in Dead Letter Queue (DLQ) + Invia Webhook di Alert
  end
```

### Rust Process-Group Runner Nativo (`rust-runner/`)
Il comando standard `child_process.kill()` di Node.js lascia spesso processi figli orfani quando gli script shell avviano demoni o sotto-interpreti. CronForge integra un binario nativo opzionale in Rust (`rust-runner/`) che esegue i carichi in **Unix Process Groups (`setsid`/`PGID`)** o **Windows Job Objects**, garantendo la terminazione deterministica dell'intero albero di processi in caso di timeout o annullamento manuale.

## Benchmark Ingegneristici Verificati

La suite automatizzata (`npm test` e `npm run test:e2e`) valida i requisiti non funzionali principali:

- **Zero Split-Brain Multi-Replica HA**: dimostra che repliche API e Scheduler separate condividono job, sessioni, chiavi KMS, leader lease e audit log su PostgreSQL 18.
- **Ingestione Log Senza Perdite**: `RunLogBatcher` assorbe flussi `stdout/stderr` intensi multi-worker senza lock contention sul database né righe perse.
- **Failover HA e Recovery da Crash**: test di chaos verificano il failover del leader lease PostgreSQL 18, il recupero automatico dei lease di Remote Agent caduti a metà esecuzione e il blocco rigoroso `FORBID_OVERLAP` sotto burst concorrenti.

## Reference Auto-Generate Correlate

- [API Interattive (Scalar)](../api-reference.md)
- [Catalogo Rotte REST API](../generated/api-routes.md)
- [Migrazioni Schema e Modelli Zod](../generated/migrations-and-models.md)
- [Metriche Prometheus e Osservabilità](../generated/prometheus-metrics.md)

## Riepilogo Tecnico

| Valore | Significato |
| --- | --- |
| 3.000+ / min | Throughput di dispatch sostenuto (<100ms P50) |
| SQLite → PG 16 | Da singolo host zero-config a cluster HA |
| AES-256-GCM | Vault Envelope + rotazione chiavi HKDF-SHA256 |
| 51 / 51 Test | Unit, connettori, chaos, carico e PoC di sicurezza |

- **Stack**: TypeScript (strict), React 19 + Tailwind CSS 4 (interfaccia ERP bilingue IT/EN), Node.js 26 LTS + Express 5, Rust PGID / Job Object Runner opzionale.
- **Persistenza e Scalabilità**: SQLite WAL (default) / PostgreSQL 16 HA, NATS JetStream, Deuxfleurs Garage S3 (`SigV4`), adapter REST Kafka/Redpanda.
- **API e Osservabilità**: Specifica **OpenAPI 3.1** bilingue + explorer interattivo **Scalar** (`/api/docs`), metriche Prometheus `/metrics`, tracing distribuito OpenTelemetry W3C OTLP.
- **Qualità e Verifica**: 51/51 test automatizzati che coprono calendari festivi e misfire, connettori live SFTP/SMTP/Archivi, test chaos di failover HA, benchmark di carico e regressioni PoC di sicurezza.
