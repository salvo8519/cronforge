# Risultati Asincroni, Artefatti Claim-Check e Event Bus Pluggabile

CronForge tratta l'esecuzione asincrona come un **contratto di integrazione enterprise governato e auditabile**, non come un semplice avvio "fire-and-forget". Sistemi esterni (ERP, microservizi, pipeline CI e flussi BI) possono avviare job in modo idempotente, prelevare risultati versionati tramite API protette da RBAC, scaricare artefatti pesanti con pattern **Claim-Check su Deuxfleurs Garage S3** e innescare azioni automatiche sui cambi di stato grazie al **Transactional Outbox** e al livello **EventSink pluggabile** (**NATS JetStream nativo · Kafka/Redpanda ready senza dipendenze rigide**).

---

## Flusso End-to-End di Integrazione

```mermaid
sequenceDiagram
  autonumber
  participant Ext as Client Esterno (ERP / API)
  participant CP as CronForge Control Plane
  participant DB as SQLite WAL / PostgreSQL 16
  participant S3 as Deuxfleurs Garage S3 (Claim-Check)
  participant Bus as EventSink Pluggabile (NATS Nativo / Kafka Ready)

  Ext->>CP: POST /api/v1/jobs/{id}/dispatch (Idempotency-Key + correlationId)
  CP->>DB: Inserisce job_run + run_results (PENDING)
  CP-->>Ext: 202 Accepted { runId, resultUrl, ackUrl }

  Note over CP: Il job viene eseguito (Locale / Rust Runner / Remote Agent)
  CP->>S3: PUT artefatto (verificato SHA-256, bucket privato)
  CP->>DB: Tx: Aggiorna run_results (READY) + state_outbox_events (result.ready)
  CP->>Bus: Pubblica result.ready (NATS JetStream / Adapter Kafka)
  CP-->>Ext: Callback firmato HKDF opzionale (Claim-Check: runId + resultUrl + sha256)

  Ext->>CP: GET /api/v1/runs/{runId}/result?presign=true (Bearer RBAC)
  CP-->>Ext: 200 OK cronforge.result.v1 + descrittori artefatti (URL SigV4 breve)

  Ext->>S3: GET su URL pre-firmato SigV4 (TTL 5m, zero credenziali S3 esposte)
  S3-->>Ext: Byte dell'artefatto (verificabili con SHA-256)

  Ext->>CP: POST /api/v1/runs/{runId}/result/ack
  CP->>DB: Tx: READY → CONSUMED + Outbox (result.consumed) + Audit Log
  CP->>CP: Valuta Regole di Transizione Stato (es. TRIGGER_JOB pulizia)
  CP->>Bus: Pubblica result.consumed
```

---

## 1. Contratto Risultato Versionato (`cronforge.result.v1`) e Macchina a Stati Pull

Ogni esecuzione asincrona espone una **busta strettamente versionata** (`schemaVersion: "cronforge.result.v1"`): i consumer esterni integrano un contratto stabile mentre possono far evolvere liberamente lo schema dati di dominio (`output.dataSchema`, es. `erp.invoice.export.v1`).

### Macchina a Stati del Prelievo Protetto

| Stato | HTTP Status (`GET /result`) | Significato e Comportamento Operativo |
|---|---|---|
| `PENDING` | `202 Accepted` (`Retry-After: 3`) | Job in coda o in esecuzione; il chiamante attende il callback firmato o riprova rispettando `Retry-After`. |
| `READY` | `200 OK` | Run completato con successo; `output.data` (con segreti oscurati), `output.artifacts` e `integrity.sha256` sono pronti al prelievo. |
| `CONSUMED` | `200 OK` | Il consumer esterno ha confermato il ritiro con `POST /api/v1/runs/{runId}/result/ack`; attore e timestamp sono salvati nell'Audit Log. |
| `FAILED` | `200 OK` | Esecuzione fallita o scaduta; exit code e dettagli errore restano nello stesso schema versionato. |
| `EXPIRED` | `410 Gone` | Il TTL configurabile (`RESULT_DEFAULT_TTL_SEC`) è scaduto; il payload non è più prelevabile. |

### Garanzie Enterprise Principali
- **Dispatch Idempotente**: Passando `Idempotency-Key` (header o body), eventuali retry di rete non duplicano mai i batch: CronForge risponde `200 OK` con `X-Idempotent-Replay: true` restituendo lo stesso `runId`.
- **Ricerca per `correlationId` Business**: I sistemi esterni possono recuperare il risultato sia via `runId` (`GET /api/v1/runs/{runId}/result`) sia direttamente tramite il proprio codice pratica/ordine (`GET /api/v1/async/results/by-correlation/{correlationId}`).
- **Callback Claim-Check di Default**: Le notifiche verso `callbackUrl` sono firmate con sotto-chiavi HKDF-SHA256 dedicate e di default (`includeOutputInCallback: false`) trasportano solo `runId`, `resultUrl` e `sha256`, mantenendo i dati sensibili dietro API protette da RBAC.

```json
{
  "schemaVersion": "cronforge.result.v1",
  "runId": "run_8a3c41e920b1",
  "jobId": "job_1c8f02a49b11",
  "correlationId": "erp-batch-20261204-01",
  "delivery": {
    "state": "READY",
    "availableAt": "2026-12-04T10:00:01.480Z",
    "consumedAt": null,
    "expiresAt": "2026-12-05T10:00:01.480Z",
    "fetchCount": 1
  },
  "execution": {
    "status": "SUCCESS",
    "exitCode": 0,
    "durationMs": 1360
  },
  "output": {
    "format": "json",
    "dataSchema": "erp.invoice.export.v1",
    "data": { "recordsExported": 420, "status": "ok" },
    "artifacts": [
      {
        "artifactId": "art_91f2a0c8",
        "name": "invoices-2026-12-04.csv",
        "mimeType": "text/csv",
        "sizeBytes": 18420,
        "sha256": "e3b0c44298fc1c149afbf4c8996fb924...",
        "storage": "garage_s3",
        "downloadUrl": "/api/v1/runs/run_8a3c41e920b1/artifacts/art_91f2a0c8/download",
        "presignedUrl": "https://garage.internal/cronforge-logs/artifacts/...?X-Amz-Signature=...",
        "expiresAt": "2026-12-04T10:05:01.480Z"
      }
    ]
  },
  "integrity": {
    "sha256": "a4f81c2e...",
    "redactedSecrets": true
  }
}
```

---

## 2. Prelievo Controllato Artefatti (Pattern Claim-Check su Deuxfleurs Garage S3)

Invece di inserire file CSV, PDF o export Parquet da decine di megabyte dentro risposte JSON o broker di eventi, CronForge implementa il **pattern Claim-Check**:

1. **Storage Privato e Verificato**: Gli artefatti allegati con `POST /api/v1/runs/{runId}/artifacts` (o prodotti dai job) vengono verificati tramite hash `SHA-256`, registrati in `run_artifacts` con TTL esplicito e archiviati su **Deuxfleurs Garage S3** (quando abilitato) oppure su uno store locale isolato e protetto da path traversal.
2. **Due Modalità di Download Controllato** (`GET /api/v1/runs/{runId}/artifacts/{artifactId}/download`):
   - **URL Pre-Firmato AWS SigV4 a Scadenza Breve (`?mode=presign`)**: Con Garage S3 attivo, CronForge genera un URL `GET` pre-firmato (`ARTIFACT_PRESIGN_TTL_SEC`, default `300s`). Il client scarica direttamente da Garage S3 senza caricare il Control Plane e **senza mai conoscere le chiavi S3**.
   - **Stream Controllato e Auditato (`?mode=stream`, default)**: Verifica RBAC (`runs:read`), controlla il TTL (`410 Gone` se scaduto), invia `X-Artifact-Sha256` + `Cache-Control: private, no-store` e registra `ARTIFACT_DOWNLOADED` nell'Audit Log immutabile a catena SHA-256.

---

## 3. Transactional Outbox e Azioni Reattive sui Cambi di Stato

Ogni transizione rilevante (`run.queued`, `run.started`, `run.succeeded`, `run.failed`, `result.ready`, `result.consumed`, `result.expired`, `artifact.stored`) viene salvata nel **Transactional Outbox (`state_outbox_events`)** nello stesso database SQLite/PostgreSQL dello stato del job, eliminando il rischio di incoerenze da dual-write.

### Regole Dichiarative di Transizione Stato (`/api/v1/events/rules`)

È possibile collegare azioni automatiche ai cambi di stato senza dover scrivere microservizi o cron di collante:

- **`TRIGGER_JOB`**: Avvia automaticamente un altro job CronForge al verificarsi di un evento — ad esempio un *Job di Pulizia Staging* solo dopo che l'ERP ha confermato `POST /result/ack` (`result.consumed`), oppure un *Job di Remediation* quando `run.failed` colpisce un tag critico. Un controllo di profondità ricorsiva impedisce cicli infiniti.
- **`WEBHOOK_PUSH`**: Invia un payload firmato HMAC-SHA256 (con protezione SSRF) verso un endpoint esterno.
- **`AUDIT_NOTE`**: Registra una nota strutturata nell'Audit Log crittografico SHA-256.

---

## 4. Strategia Event Bus Pluggabile: NATS JetStream Nativo · Kafka-Ready (Zero Lock-In)

Una scelta architetturale precisa di CronForge è **non imporre mai Apache Kafka come dipendenza rigida** per far girare l'orchestratore, pur garantendo che **aziende già standardizzate su Kafka o Redpanda possano integrarsi senza riscrivere il Control Plane**.

```mermaid
flowchart LR
  OUTBOX[("Transactional Outbox<br/>state_outbox_events<br/>(SQLite / PostgreSQL 16)")] --> ENGINE["ResultDeliveryService<br/>Dispatcher Eventi"]
  ENGINE --> RULES["Regole Interne su Cambi di Stato<br/>TRIGGER_JOB · WEBHOOK_PUSH · AUDIT_NOTE"]
  ENGINE --> IFACE["Interfaccia EventSink Pluggabile<br/>(server/resultDelivery.ts)"]
  IFACE --> NATS["NatsJetStreamEventSink<br/>Nativo · Zero Infra Extra in HA<br/>Subject: cronforge.events.&lt;type&gt;"]
  IFACE --> KAFKA["KafkaRestEventSink<br/>Zero Dipendenze Rigide npm/Broker<br/>Attivabile via KAFKA_REST_PROXY_URL<br/>(Kafka REST Proxy / Redpanda Pandaproxy)"]
```

### Perché Questa Scelta Conta (Razionale Architetturale e Consulenziale)

| Criterio | NATS JetStream Nativo (Default High-Scale) | Adapter Kafka / Redpanda Opzionale (`KafkaRestEventSink`) |
|---|---|---|
| **Impronta Operativa** | Singolo binario da ~20 MB; già usato da CronForge per la flotta Remote Agent HA e il fan-out SSE multi-pod. | **Zero dipendenza rigida** — nessun cluster JVM/KRaft obbligatorio né client npm pesante nel bundle base. |
| **Attivazione** | Automatica quando `NATS_URL` è configurato. | Attivazione immediata tramite `KAFKA_REST_PROXY_URL` + `KAFKA_TOPIC_PREFIX` (compatibile con Confluent REST Proxy e Redpanda Pandaproxy). |
| **Garanzia di Consegna** | Supportata dal Transactional Outbox `state_outbox_events` (at-least-once con ID univoci per consumer idempotenti). | Stesso Transactional Outbox `state_outbox_events` — facilmente estendibile con Debezium CDC su PostgreSQL 16 in contesti ad altissimo volume. |
| **Visibilità Runtime** | Stato live esposto su `GET /api/v1/events/outbox` (`sinks[]` segnala `hardDependency: false`). | Stato live esposto su `GET /api/v1/events/outbox` (`kafka-adapter`). |

!!! tip "Verifica Live in Scalar OpenAPI 3.1"
    Puoi testare subito l'intero flusso in **[API Interattive (Scalar)](../api-reference.md)**: autenticati con `POST /api/v1/auth/demo-login`, avvia un job con `POST /api/v1/jobs/{jobId}/dispatch`, preleva la busta versionata da `GET /api/v1/runs/{runId}/result`, conferma con `POST /api/v1/runs/{runId}/result/ack` e ispeziona `GET /api/v1/events/outbox`.
