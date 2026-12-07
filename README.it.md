<div align="center">

<img src="./docs-site/assets/cronforge-banner-it.svg" alt="CronForge — Automazione enterprise e orchestrazione processi" width="100%" />

<p>
  <a href="./README.md">English</a> &nbsp;·&nbsp; <strong>Italiano</strong>
</p>

<h2>Il control plane self-hosted per l'automazione dei processi aziendali.</h2>

<p>
  I tuoi team definiscono pianificazioni e workflow. CronForge li esegue in modo affidabile —<br />
  con calendari festivi, log in tempo reale, Vault cifrato, RBAC e audit crittografico sulla tua infrastruttura.
</p>

<p>
  <a href="https://github.com/salvo8519/cronforge/actions/workflows/ci.yml"><img src="https://github.com/salvo8519/cronforge/actions/workflows/ci.yml/badge.svg" alt="CronForge CI" /></a>
  <a href="https://salvo8519.github.io/cronforge/it/"><img src="https://img.shields.io/badge/docs-EN%20%C2%B7%20IT-1D4ED8?style=flat" alt="Documentazione EN · IT" /></a>
  <a href="https://salvo8519.github.io/cronforge/scalar.html"><img src="https://img.shields.io/badge/API-OpenAPI_3.1_%C2%B7_Scalar-2563EB?style=flat" alt="OpenAPI 3.1 Scalar" /></a>
  <a href="#benchmark-verificati-e-suite-di-test-automatizzati"><img src="https://img.shields.io/badge/test-43_superati-2EA043?style=flat" alt="Test 43 superati" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/licenza-Apache--2.0-D97706?style=flat" alt="Licenza Apache-2.0" /></a>
</p>

<p>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-Strict-1E3A5F?style=flat&logo=typescript&logoColor=white" alt="TypeScript Strict" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22+-1E3A5F?style=flat&logo=nodedotjs&logoColor=white" alt="Node.js 22+" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-1E3A5F?style=flat&logo=react&logoColor=61DAFB" alt="React 19" /></a>
  <a href="https://www.rust-lang.org/"><img src="https://img.shields.io/badge/runner-Rust_PGID-1E3A5F?style=flat&logo=rust&logoColor=white" alt="Rust PGID Runner" /></a>
  <a href="https://www.postgresql.org/"><img src="https://img.shields.io/badge/storage-SQLite_%7C_PostgreSQL_HA-1E3A5F?style=flat" alt="SQLite e PostgreSQL HA" /></a>
  <a href="#consegna-asincrona-dei-risultati-claim-check-ed-event-bus-pluggable"><img src="https://img.shields.io/badge/event_bus-NATS_%7C_Kafka_ready-0D9488?style=flat" alt="NATS e Kafka Ready" /></a>
</p>

<p>
  <a href="https://salvo8519.github.io/cronforge/it/">Documentazione</a> &nbsp;·&nbsp;
  <a href="https://salvo8519.github.io/cronforge/scalar.html">Riferimento API</a> &nbsp;·&nbsp;
  <a href="#anteprima-del-prodotto">Anteprima Prodotto</a> &nbsp;·&nbsp;
  <a href="#sintesi-esecutiva-e-proposta-di-valore">Proposta di Valore</a> &nbsp;·&nbsp;
  <a href="#perché-è-rilevante-a-livello-architetturale">Architettura</a> &nbsp;·&nbsp;
  <a href="#avvio-rapido-sviluppo-locale">Avvio Rapido</a>
</p>

</div>

---

## Sintesi Esecutiva e Proposta di Valore

Ogni azienda dipende da decine di processi operativi ricorrenti: esportazioni contabili giornaliere dall'ERP, scambio di ordini e fatture via SFTP con banche o fornitori, invio programmato di report direzionali via email, archiviazione documentale, sincronizzazione di database o controlli notturni sui sistemi. Nella maggior parte delle organizzazioni queste attività finiscono sparse tra script non documentati sui server, operazioni manuali e servizi cloud frammentati — con il risultato che i fallimenti silenziosi emergono solo quando chiama un cliente o un responsabile, le credenziali vengono salvate in chiaro e gli audit di conformità diventano un'incognita.

**CronForge** risolve il problema portando ogni automazione aziendale e IT in **un unico control plane centralizzato e self-hosted**, progettato con la chiarezza di un ERP enterprise (strutturato in **Operazioni**, **Governance** e **Sicurezza**). Invece di rincorrere script rotti su server diversi, i team ottengono piena visibilità, template operativi pronti all'uso, ripristino sicuro in caso di errore e conformità verificabile — mantenendo il 100% della sovranità sui dati e zero costi SaaS per esecuzione.

### Cosa ti permette di fare CronForge
- **Centralizzare e standardizzare le automazioni ricorrenti**: sostituisci `crontab` sparsi e script fragili con un unico catalogo governato dotato di template enterprise pronti all'uso (export ERP, trasferimenti SFTP, invio report email, archivi, controlli API, manutenzione database) che coprono circa l'80% dei flussi aziendali comuni.
- **Pianificare sui calendari aziendali reali**: configura le frequenze con un builder visuale guidato o espressioni cron standard, saltando automaticamente festività nazionali (`IT`, `EU`, `US`) e finestre di blackout personalizzate, con politiche esplicite di recupero (`SKIP`, `RUN_ONCE`, `CATCH_UP`) in caso di server offline.
- **Monitorare in tempo reale e recuperare i fallimenti in un clic**: osserva l'output dei processi in diretta, consulta la cronologia versioni con rollback immediato, ricevi notifiche istantanee sugli errori e riesegui i job falliti dalla Coda Fallimenti (Dead Letter Queue) con override opzionale dei parametri.
- **Automatizzare workflow aziendali multi-step**: collega processi dipendenti in modo visuale (es. *Estrazione ERP → Validazione → Archiviazione → Invio SFTP → Conferma Email*) affinché i passaggi successivi partano solo al successo dei precedenti, scambiando dati strutturati senza esporre segreti.
- **Proteggere le credenziali e dimostrare la conformità**: custodisci password, token API e chiavi private in un Vault cifrato con oscuramento automatico nei log (`***REDACTED***`), definisci esattamente chi può leggere, eseguire o modificare ogni modulo tramite la Matrice Ruoli e Responsabilità, e verifica ogni azione storica attraverso un Audit Log a prova di manomissione.
- **Collegare ambienti ibridi cloud e on-premises in sicurezza**: esegui attività su server cloud, cartelle locali/NAS, server SFTP, relay email e reti private di stabilimento o filiale senza aprire porte firewall in ingresso.

### Impatto di Business per Area

| Sfida Aziendale | Come CronForge la risolve | Risultato Concreto |
|---|---|---|
| **Fallimenti silenziosi e "shadow scripts"** | Catalogo unico con log in tempo reale, storico versioni/rollback, replay dalla Coda Fallimenti e webhook firmati. | Elimina i punti ciechi e riduce il tempo di ripristino da ore a secondi. |
| **Reti aziendali isolate e sedi remote** | Remote Agent esclusivamente in uscita collegano LAN private, NAS e stabilimenti senza aprire porte firewall in ingresso. | Automatizza flussi ibridi cloud + on-prem mantenendo chiuso il perimetro di rete. |
| **Pressione di sicurezza e audit** | Vault cifrato, rotazione chiavi a zero-downtime, Matrice Ruoli RBAC, SSO/MFA e Audit Log verificabile crittograficamente. | Governance pronta per audit in ambito finanza, manifattura, sanità e settori regolamentati. |
| **Lock-in SaaS e costi imprevedibili** | Self-hosted con licenza **Apache 2.0**: parte su un singolo server e scala orizzontalmente senza tariffe per esecuzione. | Total Cost of Ownership prevedibile con piena proprietà di codice e dati. |
| **Manutenzione onerosa di script custom** | Connettori nativi integrati per **SFTP**, **Email (SMTP)**, **Archivi ZIP/TAR.GZ** e **HTTP**, più sandbox container. | Meno script wrapper fragili e onboarding molto più rapido per team operativi e consulenti. |

### A chi è rivolto CronForge
- **Operations e IT Manager**: ottengono un'unica dashboard leggibile che mostra cosa è stato eseguito, cosa ha avuto successo, cosa è fallito e chi ha modificato cosa — senza doversi collegare in SSH ai server.
- **Team Platform, DevOps e Data**: orchestrano pipeline ETL/ELT multi-step, batch in container, backup e integrazioni ERP con API moderne, metriche e tracing distribuito.
- **Consulenti Tecnici e System Integrator**: consegnano ai clienti una base di automazione production-grade con licenza **Apache 2.0** e piena sovranità architetturale.

---

## Anteprima del Prodotto

### Tour Interattivo della Piattaforma

<p align="center">
  <img src="./docs-site/assets/cronforge-demo.gif" alt="CronForge — Tour Interattivo della Piattaforma (Dashboard, Job, Schedule, Log Live, RBAC, Cluster HA, Audit)" width="100%" />
  <br />
  <em>Percorso completo nel control plane ERP di CronForge: Dashboard in tempo reale, catalogo Job, builder guidato Schedule, streaming Log Live, Matrice RBAC, controlli Cluster HA e verifica crittografica dell'Audit.</em>
</p>

### Control Plane Principale — Dashboard

<p align="center">
  <img src="./docs-site/assets/screen-dashboard.png" alt="CronForge Dashboard Principale — KPI, Prossime Esecuzioni, Esecuzioni Recenti e Sidebar ERP Collassabile" width="100%" />
  <br />
  <em><strong>Dashboard</strong> — Visibilità direzionale e operativa immediata: job attivi, tasso di successo ultime 24h, fallimenti aperti, prossime esecuzioni pianificate, trend recente e navigazione ERP collassabile a tre pilastri (<strong>Operazioni</strong>, <strong>Governance</strong>, <strong>Sicurezza</strong>).</em>
</p>

### Moduli Principali a Colpo d'Occhio

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-jobs.png" alt="CronForge Catalogo Job e Connettori Nativi" width="100%" />
      <br /><br />
      <strong>1. Job — Catalogo Automazioni e Connettori Nativi</strong><br />
      Catalogo centralizzato per job Bash, Python, Node.js, PowerShell, HTTP, container e connettori nativi zero-shell (<code>SFTP</code>, <code>Email/SMTP</code>, <code>ZIP/TAR.GZ</code>) con filtri istantanei, cronologia versioni e vista visuale DAG.
    </td>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-schedule.png" alt="CronForge Builder Guidato Schedule, Calendari Festivi e Finestre di Blackout" width="100%" />
      <br /><br />
      <strong>2. Schedule — Builder Guidato, Festività e Blackout</strong><br />
      Pianifica frequenze in modo visuale o tramite espressioni cron a 5 campi, escludi automaticamente festività nazionali (<code>IT</code>, <code>EU</code>, <code>US</code>) e finestre di blackout personalizzate, imposta policy di recupero misfire e visualizza le prossime 5 esecuzioni valide.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-runs.png" alt="CronForge Storico Esecuzioni e Drawer Log SSE in Tempo Reale" width="100%" />
      <br /><br />
      <strong>3. Esecuzioni — Streaming Log Live e Tracciabilità</strong><br />
      Ispeziona stato, exit code, durata, isolamento worker e trace ID OpenTelemetry affiancati da un terminale SSE in tempo reale con ricerca istantanea nei log, riesecuzione rapida e download <code>.txt</code>.
    </td>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-roles.png" alt="CronForge Ruoli RBAC e Matrice di Responsabilità" width="100%" />
      <br /><br />
      <strong>4. Ruoli — Matrice di Responsabilità RBAC Enterprise</strong><br />
      Crea ruoli personalizzati e attiva permessi granulari di lettura, scrittura, esecuzione ed eliminazione su ogni modulo (Job, Esecuzioni, Fallimenti, Segreti, Sicurezza, Audit) con protezione anti-lockout per gli amministratori.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-secrets.png" alt="CronForge Vault Segreti Cifrato AES-256-GCM" width="100%" />
      <br /><br />
      <strong>5. Segreti — Vault Cifrato AES-256-GCM</strong><br />
      Proteggi password, chiavi API e credenziali SFTP/SMTP con cifratura envelope versionata e oscuramento automatico <code>***REDACTED***</code> su stdout, stderr, payload XCom e diagnostica.
    </td>
    <td width="50%" valign="top">
      <img src="./docs-site/assets/screen-audit.png" alt="CronForge Audit Log Immutabile con Catena SHA-256 e Merkle" width="100%" />
      <br /><br />
      <strong>6. Audit — Registro Verificabile Crittograficamente</strong><br />
      Cronologia operativa immutabile concatenata con hash <code>SHA-256</code> e sigillata in <strong>batch Merkle</strong> periodici, con verifica d'integrità in un clic per audit di conformità e sicurezza.
    </td>
  </tr>
</table>

---

## Perché È Rilevante a Livello Architetturale

Oltre alla chiarezza della sua interfaccia in stile ERP, CronForge è progettato come **sistema distribuito production-grade** e non come semplice wrapper di cron:

1. **Elasticità da Zero-Config ad Alta Disponibilità**: si avvia in pochi secondi su una singola macchina con **SQLite WAL** integrato, ma la stessa codebase TypeScript si separa in ruoli stateless (`CRONFORGE_ROLE=all|api|scheduler|worker`) per scalare orizzontalmente su **PostgreSQL 16 HA** (con leader election via lease), **NATS JetStream** e **Deuxfleurs Garage S3** — senza riscrivere una riga applicativa.
2. **Ingegneria della Sicurezza Defense-in-Depth**:
   - **Envelope Encryption e Rotazione Chiavi**: segreti, chiavi webhook e backup sono cifrati con `AES-256-GCM` tramite chiavi versionate `HKDF-SHA256` con rotazione atomica a zero-downtime e sotto-chiavi separate per dominio.
   - **Hardening di Rete e Filesystem**: protezioni SSRF dual-stack IPv4/IPv6 bloccano reti private, NAT64, IPv4-mapped IPv6 ed endpoint di metadata cloud; i mount host consentiti sono canonicalizzati con `realpath` per impedire symlink escape; chiamate HTTP/S3 rifiutano redirect non sicuri.
   - **Sicurezza Supply-Chain e Fleet Trust**: i Remote Agent si autenticano tramite token di enrollment monouso, supportano Mutual TLS (`mTLS`) con certificate pinning e verificano firme asimmetriche **Ed25519** prima di installare aggiornamenti.
   - **Auditabilità Crittografica**: ogni azione amministrativa e operativa è concatenata in una hash chain `SHA-256` ancorata periodicamente in **batch Merkle** per rilevare istantaneamente qualsiasi alterazione.
3. **Isolamento Deterministico dei Processi**: i carichi di lavoro possono essere eseguiti in container effimeri induriti (`Docker`/`Podman` con `--read-only --cap-drop=ALL`), connettori nativi zero-shell oppure tramite un **Rust Runner** nativo opzionale (`Unix PGID` / `Windows Job Objects`) che termina in modo pulito l'intero albero di sotto-processi su timeout o cancellazione.
4. **Integrazione Enterprise System-to-System (Zero Lock-In)**: ERP esterni e microservizi possono attivare job in modo idempotente (`Idempotency-Key`), leggere risultati strutturati versionati (`cronforge.result.v1`) con conferma esplicita (`ACK`), scaricare file pesanti tramite **URL pre-firmati S3 Claim-Check** e instradare eventi di ciclo di vita tramite un **Transactional Outbox** compatibile nativamente con **NATS JetStream** e pronto per **Kafka / Redpanda** senza dipendenze JVM.

---

## Riepilogo Tecnico

| Dimensione | Dettagli Implementativi |
|---|---|
| **Control Plane Frontend** | React 19, TypeScript (strict), Tailwind CSS 4, sidebar ERP collassabile a 3 pilastri (**Operazioni**, **Governance**, **Sicurezza**), UI bilingue (`EN`/`IT`), drawer log live SSE, canvas visuale DAG, Command Palette `⌘K`. |
| **Backend e API** | Node.js 22+, Express 4, router modulari per dominio (`server/routes/*`), validazione runtime Zod, envelope JSON versionato v1, specifica bilingue **OpenAPI 3.1** + explorer interattivo **Scalar** (`/api/docs`). |
| **Persistenza e Migrazioni** | Layer SQL dual-dialect (**SQLite WAL** di default + adapter **PostgreSQL 16 HA**) con migrazioni versionate con checksum SHA-256 e leader election HA. |
| **Esecuzione e Connettori** | Executor multi-runtime (`Bash`, `Python`, `Node.js`, `PowerShell`, `HTTP`, container effimeri `Docker/Podman`, connettori nativi `SFTP`, `SMTP`, `ZIP/TAR.GZ`), **Rust PGID / Job Object Runner** opzionale, Remote Agent outbound (`NATS JetStream` / `HTTPS-SSE`). |
| **Integrazione Asincrona e Storage** | Macchina a stati Pull + ACK `cronforge.result.v1`, offload log e artefatti Claim-Check su **Deuxfleurs Garage S3** (`SigV4`), Transactional Outbox, Regole di Transizione di Stato, EventSink pluggable NATS / Kafka REST. |
| **Sicurezza e Governance** | KMS `AES-256-GCM` + `HKDF-SHA256`, `scrypt` + sessioni `HttpOnly` + CSRF a doppio livello, SSO OIDC PKCE/JWKS, MFA TOTP, API key Bearer con scope, Matrice RBAC personalizzabile, Audit Log `SHA-256` + Merkle, backup cifrati. |
| **Osservabilità e Qualità** | Metriche Prometheus `/metrics` (protette da Bearer token), tracing OpenTelemetry W3C `traceparent` OTLP, **43/43 test automatizzati** (unit, integrazione, policy festività, sandbox connettori SFTP/SMTP, chaos, load e regressioni security PoC), throughput verificato **3.000+ job/min**. |

---

## Architettura Tecnica e Backend

CronForge è progettato come **backend distribuito separabile per ruolo** (`CRONFORGE_ROLE=all|api|scheduler|worker`), permettendo alla stessa codebase di scalare da un singolo nodo edge a un cluster multi-replica ad Alta Disponibilità.

```mermaid
flowchart TB
  subgraph Client["Control Plane UI & API Consumers"]
    UI["React 19 ERP Control Plane<br/>Operazioni · Governance · Sicurezza · Live SSE · DAG"]
    CLI["CI/CD & Sistemi Esterni<br/>API Key Scoped · OIDC SSO · Scalar OpenAPI 3.1"]
  end

  subgraph CP["Express Control Plane (server/platform.ts + server/routes/*)"]
    AUTH["Middleware AuthN / AuthZ<br/>scrypt · Sessioni · CSRF Doppio · TOTP · RBAC · Rate Limiter"]
    API["Router REST & SSE Modulari<br/>Jobs · Runs · DAG · Vault · Agents · Security · Audit · System"]
    SCHED["HA Scheduler & DAG Engine<br/>Leader Lease · Festività & Blackout · Misfire · Concurrency · XCom · DLQ"]
  end

  subgraph Data["Persistenza, Segreti & Offload Oggetti"]
    DB[("Storage Dual-Dialect<br/>SQLite WAL (Default) / PostgreSQL 16 HA")]
    KMS["Vault & Envelope KMS<br/>AES-256-GCM + Rotazione Chiavi HKDF-SHA256"]
    S3[("Deuxfleurs Garage S3<br/>Offload Log & Artefatti Claim-Check SigV4")]
  end

  subgraph Execution["Execution Fabric"]
    LOCAL["Executor Multi-Runtime Locale<br/>Shell · Node · Python · PowerShell · HTTP · Docker/Podman · SFTP/SMTP/Archive"]
    RUST["Native Rust Runner (rust-runner/)<br/>Unix PGID / Windows Job Objects"]
    BUS["Trasporto Adattivo Agent<br/>HTTPS SSE / NATS JetStream"]
    AGENTS["Remote Agent On-Prem / LAN<br/>mTLS Pinning · Release Firmate Ed25519"]
  end

  subgraph Obs["Osservabilità & Conformità"]
    PROM["Prometheus /metrics (Bearer Token)"]
    OTEL["OpenTelemetry OTLP"]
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

### Pilastri Architetturali Backend
1. **Control Plane Modulare (`server/platform.ts`, `server/routes/*.ts`)**: router Express isolati per dominio con validazione rigorosa Zod, gestione centralizzata degli errori e generazione programmatica bilingue OpenAPI 3.1 (`server/openapi.ts`).
2. **Persistenza Dual-Dialect (`server/db.ts`, `server/migrations.ts`, `server/pgAdapter.ts`)**: motore SQL unificato su **SQLite WAL** zero-config e **PostgreSQL 16 HA** in produzione con migrazioni a checksum SHA-256 e leader election basata su lease.
3. **Isolamento Deterministico dei Processi (`rust-runner/`)**: executor nativo opzionale in **Rust** che avvolge i processi in **Unix Process Groups (`setsid`/`PGID`)** o **Windows Job Objects**, garantendo la terminazione pulita dell'intero albero di sotto-processi su timeout o annullamento.
4. **Pipeline Log e Code ad Alto Throughput (`server/logBatcher.ts`, `server/jetstream.ts`, `server/garageStorage.ts`)**: l'ingestione a batch (`RunLogBatcher`) elimina la contesa sui lock di scrittura DB; **NATS JetStream** gestisce code durevoli e fan-out SSE cross-pod; **Deuxfleurs Garage S3** (`SigV4`) scarica log storici, payload XCom e artefatti Claim-Check.

---

## Consegna Asincrona dei Risultati, Claim-Check ed Event Bus Pluggable

CronForge è pensato per **integrazioni enterprise system-to-system** (ERP, microservizi, pipeline BI) senza imporre infrastrutture di messaggistica pesanti fin dal primo giorno:

```mermaid
flowchart LR
  CLIENT["Client Esterno / ERP<br/>POST /dispatch (Idempotency-Key)"] --> CP["CronForge Control Plane<br/>Macchina a Stati cronforge.result.v1<br/>PENDING → READY → CONSUMED / EXPIRED"]
  CP --> S3[("Deuxfleurs Garage S3<br/>Artefatti Claim-Check<br/>URL Pre-Firmati SigV4 a Breve Durata")]
  CP --> OUTBOX[("Transactional Outbox<br/>state_outbox_events")]
  OUTBOX --> RULES["Regole Transizione Stato<br/>TRIGGER_JOB · WEBHOOK_PUSH · AUDIT_NOTE"]
  OUTBOX --> SINK["Layer EventSink Pluggable"]
  SINK --> NATS["NATS JetStream<br/>Bus HA Nativo"]
  SINK --> KAFKA["Adapter Kafka / Redpanda<br/>Zero Dipendenze Hard (KAFKA_REST_PROXY_URL)"]
```

- **Contratto Risultati Versionato (`cronforge.result.v1`) e Pull Protetto**: i chiamanti esterni avviano job in modo idempotente (`Idempotency-Key`), recuperano risultati strutturati privi di segreti via `GET /api/v1/runs/{runId}/result` o per `correlationId` (`202 PENDING`, `200 READY/CONSUMED/FAILED`, `410 EXPIRED`) e confermano la presa in carico con `POST /api/v1/runs/{runId}/result/ack`.
- **Recupero Controllato Artefatti Claim-Check (Deuxfleurs Garage S3)**: invece di far transitare file pesanti nei callback API o nei broker, CronForge salva gli artefatti con checksum SHA-256 e TTL su **Garage S3** (o storage locale protetto) ed emette **URL pre-firmati AWS SigV4 a breve durata** (`?mode=presign`) o download auditati con RBAC — senza mai esporre credenziali S3 ai consumer.
- **Transactional Outbox e Regole Reattive**: ogni evento di ciclo di vita (`result.ready`, `result.consumed`, `run.failed`, `artifact.stored`) è scritto atomicamente in `state_outbox_events` e valutato contro regole dichiarative (`/api/v1/events/rules`) per attivare job di cleanup (`TRIGGER_JOB`), webhook firmati (`WEBHOOK_PUSH`) o note di conformità (`AUDIT_NOTE`).
- **Event Bus Pluggable — Nativo NATS, Pronto per Kafka/Redpanda senza Lock-In**: funziona nativamente su **NATS JetStream** per deploy HA leggeri offrendo al contempo un **`KafkaRestEventSink`** integrato senza dipendenze hard (`KAFKA_REST_PROXY_URL` per Confluent REST Proxy / Redpanda Pandaproxy) alimentato dal Transactional Outbox. Guida completa in `docs-site/docs/it/architecture/async-events-and-results.md`.

### Sicurezza e Defense-in-Depth

| Dominio | Implementazione |
|---|---|
| **Segreti e KMS** | Envelope encryption (`AES-256-GCM`) con chiavi versionate HKDF-SHA256, rotazione atomica a zero-downtime e sotto-chiavi HKDF separate per le firme dei callback asincroni. |
| **AuthN, RBAC e CSRF** | Hashing password `scrypt`, sessioni `HttpOnly`/`SameSite=Lax`, CSRF a doppio livello (`X-CSRF-Token` + `X-Requested-With`), MFA TOTP, SSO OIDC PKCE/JWKS, API key con scope e Matrice Ruoli RBAC personalizzabile. |
| **SSRF e Isolamento Egress** | Protezione DNS + IPv4/IPv6 che blocca loopback, RFC1918, NAT64, IPv4-mapped IPv6 (`::ffff:a9fe:a9fe`) e metadata cloud (`169.254.169.254`, `fd00:ec2::254`, `100.100.100.200`), rifiuto dei redirect manuali e rimozione credenziali cross-origin. |
| **Isolamento Filesystem** | Mount host-to-container allowlistati validati via `fs.realpathSync` per impedire symlink escape verso `/etc`, `/root`, `/proc` o socket container. |
| **Audit Immutabile** | Audit Log immutabile a catena SHA-256 + ancoraggio Merkle-batch, snapshot cifrati point-in-time con checksum SHA-256 e redazione ricorsiva dei segreti su log, XCom e diagnostica connettori. |
| **Hardening Operativo** | Protezione dedicata Bearer token su `/metrics`, auth opzionale su `/api/docs`, rate limiter a finestra mobile su auth/API/enrollment agent, React `ErrorBoundary` e guardia globale sessione `401`. |

### Benchmark Verificati e Suite di Test Automatizzati

La suite di test (`npm test`) esegue **43 test automatizzati** tra unit, integrazione, policy di schedulazione, sandbox connettori nativi, async-outbox, chaos, load e regressioni di sicurezza:
- **Throughput Sostenuto di Dispatch**: supera **3.000+ job/min** con latenza P50 inferiore a 100 ms e zero righe di log perse in `RunLogBatcher`.
- **Governance Schedule e Connettori Nativi**: verifica calendari festivi dinamici (inclusa Pasquetta), finestre di blackout, policy misfire `SKIP`/`RUN_ONCE`/`CATCH_UP` ed esecuzioni reali end-to-end sui connettori `SFTP`, `SMTP` e `ZIP/TAR.GZ`.
- **Chaos e Ripristino HA**: valida failover della leader election, watchdog dei lease per Remote Agent caduti e contesa sui lock concorrenti `FORBID_OVERLAP`.
- **Regressioni Security PoC** (`tests/security-audit-regression.test.ts`): dimostra il blocco SSRF su IPv4-mapped IPv6, il rifiuto dei symlink escape sui mount, il blocco dei redirect `302` su Garage S3, il controllo `secrets:read` e la redazione nei test connettori, l'isolamento HKDF delle firme callback, i confronti CSRF constant-time e il rate limiting sull'enrollment degli agent.

---

## Documentazione e Riferimento API Interattivo

CronForge include un **portale di Documentazione bilingue (`docs-site/`, inglese predefinito + italiano `/it/`)** e un **explorer API interattivo OpenAPI 3.1 bilingue (`EN` / `IT`) basato su Scalar** con esempi eseguibili dal vivo (health check, demo-login in un clic, storico esecuzioni con timestamp ed exit code, log, anteprima cron e metriche Prometheus):

- **Riferimento API Live Bilingue (Istanza in esecuzione)**: `http://localhost:3000/api/docs?lang=it` (selettore `EN` / `IT` nell'intestazione, test live con `POST /api/v1/auth/demo-login`, ispezione di `GET /api/v1/runs`, `GET /api/v1/runs/{runId}/logs` e `GET /metrics`).
- **Documentazione Live Bilingue (Istanza in esecuzione)**: `http://localhost:3000/docs/it/` (IT) e `http://localhost:3000/docs/` (EN).
- **Deploy Automatico su GitHub Pages**: ogni push su `main` attiva `.github/workflows/docs-pages.yml`, eseguendo `npm run docs:sync` + `npm run docs:build` (EN + IT + Scalar).
  - **Generato Automaticamente dal Codice (`npm run docs:sync`)**: specifiche OpenAPI 3.1 bilingui (`EN`/`IT`) + Scalar HTML statico, inventario completo rotte Express, riferimento variabili `.env.example`, Matrice Ruoli e Permessi RBAC, migrazioni SQLite/PostgreSQL e modelli Zod, metriche Prometheus.
  - **Guide Curate Manualmente (EN + IT)**: Panoramica Esecutiva e Proposta di Valore, Architettura di Sistema e Backend, Risultati Asincroni ed Event Bus, Sicurezza Enterprise, Deploy e Operatività.

```bash
npm run docs:sync   # Estrae OpenAPI 3.1 bilingue, rotte, env var, RBAC, schema DB e metriche
npm run docs:dev    # Anteprima locale della documentazione con live reload
npm run docs:build  # Genera il portale statico bilingue (EN + IT + Scalar) in docs-site/site/
```

> **Setup GitHub Pages**: abilita **Settings → Pages → Source: GitHub Actions** per pubblicare automaticamente il portale bilingue ad ogni push su `main`.

---

## Avvio Rapido (Sviluppo Locale)

### Prerequisiti
- **Node.js 22+** e **npm 10+**
- *(Opzionale)* **Docker** per eseguire la sandbox locale SFTP/Email (`dev-tools`) o il cluster ad Alta Disponibilità
- *(Opzionale)* **Toolchain Rust** per compilare il binario nativo `rust-runner`

### Esecuzione in Locale
```bash
git clone https://github.com/salvo8519/cronforge.git
cd cronforge
cp .env.example .env
npm install
npm run dev
```

Apri nel browser:
- Control Plane UI: `http://localhost:3000`
- Riferimento API Live Bilingue (Scalar): `http://localhost:3000/api/docs?lang=it` (o `/api/docs`)
- Documentazione Locale (dopo `npm run docs:build`): `http://localhost:3000/docs/it/` (o `/docs/`)

### Sandbox Connettori Locale Opzionale (Mailpit + SFTPGo)
Per testare in sicurezza i job nativi **Email (SMTP)** e **SFTP** in locale o staging senza toccare server esterni:
```bash
# Imposta prima DEV_MAILPIT_USER/PASS e DEV_SFTPGO_ADMIN_USER/PASS in .env
docker compose -f docker-compose.dev-tools.yml up -d
```
Entrambi i servizi si legano esclusivamente a `127.0.0.1` (loopback-only) e disabilitano FTP in chiaro.

---

## Produzione e Deploy ad Alta Disponibilità

### Build Standalone Hardened
```bash
export NODE_ENV=production
export CRONFORGE_MASTER_KEY="$(openssl rand -hex 32)"
export CRONFORGE_INITIAL_ADMIN_PASSWORD="<strong-random-password>"
export ALLOW_DEMO_LOGIN=false
export STRICT_FRAME_OPTIONS=true

npm ci
npm run build
npm start
```

### Cluster HA ad Alta Scalabilità (`PostgreSQL 16` + `NATS JetStream` + `Garage S3`)
```bash
export CRONFORGE_MASTER_KEY="$(openssl rand -hex 32)"
export POSTGRES_PASSWORD="$(openssl rand -base64 24)"
# Sostituisci i token segnaposto in garage.toml prima dell'avvio
docker compose -f docker-compose.highscale.yml up -d --build
```

---

## Struttura del Progetto

```text
├── server.ts                    # Entrypoint Express + Vite dev/prod + mount statico /docs
├── server/
│   ├── platform.ts              # Bootstrap control plane, auth/CSRF e middleware
│   ├── routes/                  # Router API modulari (job/esecuzioni, sicurezza, agent, DAG, segreti)
│   ├── openapi.ts               # Specifica OpenAPI 3.1 bilingue + UI Scalar Enterprise
│   ├── security.ts              # Protezioni SSRF IPv4/IPv6, validazione mount symlink, rate limiter
│   ├── executor.ts              # Esecuzione multi-runtime, timeout e hardening redirect
│   ├── nativeConnectors.ts      # Connettori nativi SFTP, Email SMTP e Archivi ZIP/TAR.GZ
│   ├── db.ts / migrations.ts    # Bridge SQLite WAL + PostgreSQL e migrazioni SHA-256
│   ├── resultDelivery.ts        # cronforge.result.v1, Claim-Check, Outbox, Regole ed EventSink NATS/Kafka
│   ├── garageStorage.ts         # Offload SigV4 su Deuxfleurs Garage S3 e URL pre-firmati
│   └── jetstream.ts             # Dispatch durevole NATS JetStream, eventi di stato e fan-out SSE
├── src/
│   ├── App.tsx                  # Shell ERP Control Plane (Operazioni / Governance / Sicurezza)
│   ├── pages/                   # Dashboard, Job, Schedule, Esecuzioni, Fallimenti, Vault, Ruoli, Sicurezza, Audit
│   └── components/              # Componenti modulari governance, sicurezza, schedule, log e UI
├── docs-site/                   # Portale Documentazione bilingue (EN/IT) + explorer Scalar statico
├── scripts/
│   ├── sync-docs.ts             # Motore di sincronizzazione codice → Markdown e OpenAPI
│   └── build-docs.mjs           # Wrapper build e preview documentazione bilingue
├── agent/                       # Demone Remote Agent standalone per flotte on-prem/LAN
├── rust-runner/                 # Runner nativo Rust per gruppi di processi (Unix PGID / Win Job Objects)
├── installer/                   # Pacchetti di installazione Windows (.exe), macOS (.pkg), Linux (.deb/.tar.gz)
├── tests/                       # 43 test automatizzati unit, connettori, schedule, chaos, load e security PoC
└── .github/workflows/           # CI, Release Multi-OS e Deploy Automatico Documentazione su GitHub Pages
```

## Comandi Principali

```bash
npm run lint        # Verifica rigorosa dei tipi TypeScript (tsc --noEmit)
npm test            # Esegue tutti i 43 test unit, integrazione, connettori, chaos, load e security PoC
npm run build       # Bundle di produzione frontend (Vite)
npm run docs:sync   # Sincronizza OpenAPI 3.1 bilingue e documentazione auto-generata dal sorgente
npm run docs:build  # Compila il portale statico bilingue (EN + IT + Scalar)
```

## Sicurezza, Contributi e Licenza

- **Policy di Sicurezza e Checklist di Produzione**: [SECURITY.md](./SECURITY.md)
- **Linee Guida Contributi e Contributor License Agreement (CLA)**: [CONTRIBUTING.md](./CONTRIBUTING.md)
- **Licenza**: [Apache License 2.0](./LICENSE) — consulta [NOTICE](./NOTICE) per attribuzioni e marchi.

---

<sub>Portale di documentazione basato su <a href="https://zensical.org/">Zensical</a> · Riferimento API interattivo basato su <a href="https://scalar.com/">Scalar</a>.</sub>
