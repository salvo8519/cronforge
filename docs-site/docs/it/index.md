---
title: CronForge
hide:
  - toc
---

<div class="cf-hero" markdown>

<img src="assets/logo.svg" alt="CronForge" class="cf-hero-logo" />

<h1 class="cf-hero-title">CronForge</h1>

<p class="cf-hero-subtitle">Automazione enterprise e orchestrazione processi.</p>

<p class="cf-hero-lead">Dagli script ERP ricorrenti ai workflow ibridi cloud e on-prem — sulla tua infrastruttura.</p>

<p class="cf-hero-desc">CronForge raccoglie tutte le automazioni aziendali e IT ricorrenti in un unico control plane self-hosted. Pianificazioni con calendari festivi, workflow visuali, log in tempo reale, Vault cifrato AES-256-GCM, governance RBAC granulare e audit log verificabile — progettato per partire su un solo server e scalare a un cluster ad alta disponibilità.</p>

<div class="cf-hero-actions">
  <a href="operations/deployment-and-scaling/" class="cf-btn cf-btn-primary">Inizia subito</a>
  <a href="api-reference/" class="cf-btn cf-btn-secondary">Riferimento API</a>
</div>

<div class="cf-hero-cmd" markdown>
```bash
git clone https://github.com/salvo8519/cronforge.git && cd cronforge && npm install && npm run dev
```
</div>

</div>

---

## Sintesi Esecutiva e Proposta di Valore

Ogni azienda dipende ogni giorno da decine di processi operativi ricorrenti: esportazioni contabili dall'ERP, scambio di file ordini e fatture via SFTP con banche o fornitori, invio di report direzionali via email, archiviazione di documenti, sincronizzazione di database e controlli notturni di sistema. Nella pratica, questi flussi finiscono sparsi su server non documentati, script manuali o strumenti scollegati: quando un processo si blocca nessuno se ne accorge finché non chiama un cliente o un responsabile, le credenziali restano scritte in chiaro e gli audit di conformità diventano un problema.

**CronForge** risolve questa frammentazione portando tutte le automazioni aziendali e IT in **un unico pannello di controllo self-hosted**, strutturato con la chiarezza di un ERP enterprise (**Operazioni**, **Governance** e **Sicurezza**). I team dispongono di modelli pronti all'uso che coprono circa l'80% delle automazioni aziendali più comuni, calendari intelligenti con festività e finestre di esclusione, monitoraggio in tempo reale, ripristino immediato dei fallimenti, cassaforte cifrata per le credenziali e registro di audit verificabile — mantenendo il 100% della sovranità sui dati e zero costi SaaS per singola esecuzione.

### Cosa Permette di Fare CronForge

- **Centralizzare e Standardizzare le Automazioni**: Sostituisce `crontab` sparsi e script fragili con un unico catalogo governato, completo di cronologia versioni, confronto modifiche e ripristino in un clic.
- **Pianificare Secondo i Calendari Aziendali Reali**: Configura le frequenze con costruttore guidato o sintassi cron, saltando automaticamente festività nazionali (`IT`, `EU`, `US`) e finestre di blocco personalizzate, con regole chiare di recupero (`SKIP`, `RUN_ONCE`, `CATCH_UP`) in caso di fermo server.
- **Orchestrare Flussi Multi-Fase**: Collega visivamente processi dipendenti tra loro (es. *Export ERP → Archiviazione → Invio SFTP → Email di conferma*), passando dati strutturati tra uno step e il successivo senza mai esporre segreti.
- **Monitorare in Diretta e Ripristinare gli Errori**: Osserva i log in streaming live, ricevi notifiche firmate in caso di anomalia e riesegui i job falliti singolarmente o in blocco dalla coda fallimenti (DLQ).
- **Proteggere le Credenziali e Dimostrare la Conformità**: Custodisce password, token e chiavi in un Vault cifrato con oscuramento automatico nei log (`***REDACTED***`), definisce chi può accedere a ogni modulo tramite la Matrice Ruoli e certifica ogni operazione in un Audit Log antimanomissione.

### Valore di Business per Area Operativa

| Criticità Aziendale | Come la Risolve CronForge |
|---|---|
| **Script "Ombra" ed Errori Silenziosi** | Pannello unico con log in tempo reale, versioning con rollback, coda fallimenti (DLQ) con replay e notifiche webhook firmate. |
| **Reti Aziendali Isolate e Sedi Remote** | **Remote Agent** esclusivamente outbound collegano LAN aziendali, NAS e sedi produttive senza aprire alcuna porta in ingresso sul firewall. |
| **Sicurezza e Requisiti di Audit** | **Vault AES-256-GCM** con rotazione chiavi a zero downtime, **Matrice Ruoli RBAC** personalizzabile, **SSO OIDC / MFA TOTP** e **Audit Log SHA-256 + Merkle**. |
| **Costi SaaS e Lock-In Tecnologico** | Self-hosted con licenza **Apache 2.0**: parte su un singolo host (**SQLite WAL**) e scala orizzontalmente verso **PostgreSQL 16 HA + NATS JetStream + Garage S3** senza riscritture. |
| **Manutenzione Elevata su Script Manuali** | Connettori nativi zero-shell per **SFTP**, **Email (SMTP)**, **Archivi ZIP/TAR.GZ** e chiamate **HTTP**, più sandbox container e **Rust Runner** nativo per la chiusura pulita dei processi. |

## Panoramica Visiva dell'Applicazione

### Tour Animato della Piattaforma

<p align="center">
  <img src="assets/cronforge-demo.gif" alt="CronForge — Tour Animato della Piattaforma" class="cf-banner" />
  <br />
  <em>Panoramica completa del pannello di controllo ERP di CronForge: Dashboard live, catalogo Job, costruttore Schedule, log in diretta, Matrice Ruoli RBAC, Cluster HA e verifica crittografica dell'Audit.</em>
</p>

### Schermata Principale — Dashboard

<p align="center">
  <img src="assets/screen-dashboard.png" alt="CronForge — Dashboard Principale" class="cf-banner" />
  <br />
  <em><strong>Dashboard</strong> — Visibilità immediata su job attivi, affidabilità 24h, fallimenti aperti, prossime esecuzioni, andamento recente e barra di navigazione ERP collassabile su tre pilastri (<strong>Operazioni</strong>, <strong>Governance</strong>, <strong>Sicurezza</strong>).</em>
</p>

### Le Sezioni Principali in Breve

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screen-jobs.png" alt="Catalogo Job e Connettori Nativi" />
      <br /><br />
      <strong>1. Job — Catalogo Automazioni e Connettori</strong><br />
      Catalogo unificato per script Bash, Python, Node.js, PowerShell, chiamate HTTP, container e connettori nativi (<code>SFTP</code>, <code>Email/SMTP</code>, <code>Archivi ZIP/TAR.GZ</code>) con cronologia versioni e vista DAG.
    </td>
    <td width="50%" valign="top">
      <img src="assets/screen-schedule.png" alt="Costruttore Schedule, Festività e Finestre di Esclusione" />
      <br /><br />
      <strong>2. Schedule — Festività e Finestre di Blocco</strong><br />
      Costruttore visuale e tester cron con calendari festivi nazionali (<code>IT</code>, <code>EU</code>, <code>US</code>), finestre di esclusione personalizzate, policy misfire e anteprima immediata delle prossime 5 esecuzioni.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screen-runs.png" alt="Esecuzioni e Log in Diretta" />
      <br /><br />
      <strong>3. Esecuzioni — Log Live e Tracciabilità</strong><br />
      Storico completo delle esecuzioni affiancato da un terminale live in streaming SSE con ID di trace OpenTelemetry, ricerca nei log, riesecuzione rapida e download <code>.txt</code>.
    </td>
    <td width="50%" valign="top">
      <img src="assets/screen-roles.png" alt="Matrice di Responsabilità Ruoli RBAC" />
      <br /><br />
      <strong>4. Ruoli — Matrice di Responsabilità RBAC</strong><br />
      Governance granulare degli accessi per creare ruoli personalizzati e definire chi può leggere, modificare, eseguire o eliminare risorse in ogni modulo aziendale.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/screen-secrets.png" alt="Vault Segreti Cifrati AES-256-GCM" />
      <br /><br />
      <strong>5. Segreti — Vault Cifrato AES-256-GCM</strong><br />
      Cassaforte cifrata con chiavi versionate KMS per password, token e credenziali SFTP/SMTP, con oscuramento automatico <code>***REDACTED***</code> in tutti i log.
    </td>
    <td width="50%" valign="top">
      <img src="assets/screen-audit.png" alt="Audit Log Antimanomissione SHA-256 e Merkle" />
      <br /><br />
      <strong>6. Audit — Registro Verificabile Antimanomissione</strong><br />
      Registro immutabile delle operazioni concatenato con hash <code>SHA-256</code> e sigillato in batch <strong>Merkle</strong>, con verifica crittografica dell'integrità in un solo clic.
    </td>
  </tr>
</table>

## Perché è Rilevante a Livello Architetturale

Oltre alla semplicità d'uso da ERP, CronForge è progettato come un **sistema distribuito pronto per ambienti enterprise**, non come un semplice wrapper di cron:

- **Architettura Elastica e Scomponibile per Ruoli**: La stessa codebase TypeScript parte zero-config su una singola macchina oppure si suddivide in nodi scalabili indipendenti (`api`, `scheduler`, `worker`) coordinati da leader election su PostgreSQL e code persistenti NATS JetStream.
- **Sicurezza Defense-in-Depth**: Integra cifratura envelope (`AES-256-GCM` + rotazione chiavi `HKDF-SHA256`), aggiornamenti agent firmati asimmetricamente con **Ed25519**, Mutual TLS (`mTLS`), protezione SSRF IPv4/IPv6, isolamento filesystem anti-symlink con `realpath` e catena di audit ancorata con alberi Merkle.
- **Integrazione Enterprise System-to-System Senza Lock-In**: Supporta dispatch asincrono idempotente (`Idempotency-Key`), macchina a stati versionata dei risultati (`cronforge.result.v1` Pull + ACK), scambio di artefatti pesanti con pattern **Claim-Check** su S3 tramite URL pre-firmati, **Transactional Outbox** e sink eventi pluggabili per **NATS JetStream** o **Kafka / Redpanda**.

## Riepilogo Tecnico

<div class="cf-kpi-grid">
  <div class="cf-kpi-card">
    <div class="cf-kpi-value">3.000+ / min</div>
    <div class="cf-kpi-label">Throughput di dispatch sostenuto (&lt;100ms P50)</div>
  </div>
  <div class="cf-kpi-card">
    <div class="cf-kpi-value">SQLite → PG 16</div>
    <div class="cf-kpi-label">Da singolo host zero-config a cluster HA</div>
  </div>
  <div class="cf-kpi-card">
    <div class="cf-kpi-value">AES-256-GCM</div>
    <div class="cf-kpi-label">Vault Envelope + rotazione chiavi HKDF-SHA256</div>
  </div>
  <div class="cf-kpi-card">
    <div class="cf-kpi-value">51 / 51 Test</div>
    <div class="cf-kpi-label">Unit, connettori, chaos, carico e PoC di sicurezza</div>
  </div>
</div>

- **Stack**: TypeScript (strict), React 19 + Tailwind CSS 4 (interfaccia ERP bilingue IT/EN), Node.js 26 LTS + Express 5, Rust PGID / Job Object Runner opzionale.
- **Persistenza e Scalabilità**: SQLite WAL (default) / PostgreSQL 16 HA, NATS JetStream, Deuxfleurs Garage S3 (`SigV4`), adapter REST Kafka/Redpanda.
- **API e Osservabilità**: Specifica **OpenAPI 3.1** bilingue + explorer interattivo **Scalar** (`/api/docs`), metriche Prometheus `/metrics`, tracing distribuito OpenTelemetry W3C OTLP.
- **Qualità e Verifica**: 51/51 test automatizzati che coprono calendari festivi e misfire, connettori live SFTP/SMTP/Archivi, test chaos di failover HA, benchmark di carico e regressioni PoC di sicurezza.

## Mappa della Documentazione

Questa documentazione separa le **guide narrative curate a mano** dalle **reference tecniche auto-generate dal codice** tramite `npm run docs:sync`:

- **Guide Narrative (EN + IT)**:
  - [Architettura di Sistema e Backend](architecture/system-and-backend.md)
  - [Risultati Asincroni (`cronforge.result.v1`), Artefatti Claim-Check e Event Bus (NATS / Kafka-Ready)](architecture/async-events-and-results.md)
  - [Sicurezza Enterprise e Defense-in-Depth](security/enterprise-security.md)
  - [Deploy, Scalabilità e Operazioni](operations/deployment-and-scaling.md)
- **Reference Auto-Generata dal Codice**:
  - [Documentazione API (Scalar)](api-reference.md)
  - [Catalogo Rotte REST API](generated/api-routes.md)
  - [Variabili di Ambiente](generated/environment-variables.md)
  - [Matrice Ruoli e Permessi RBAC](generated/rbac-matrix.md)
  - [Migrazioni Schema e Modelli Zod](generated/migrations-and-models.md)
  - [Metriche Prometheus e Osservabilità](generated/prometheus-metrics.md)
