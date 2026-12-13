---
title: CronForge
hide:
  - navigation
  - toc
---

<div class="cf-hero" markdown>

![CronForge](assets/logo.svg){ width="96" }

# CronForge

<p class="cf-tagline">Automazione enterprise e orchestrazione processi.</p>

<p class="cf-promise">Dagli script ERP ricorrenti ai workflow ibridi cloud e on-prem — sulla tua infrastruttura.</p>

CronForge raccoglie tutte le automazioni aziendali e IT ricorrenti in un unico control plane self-hosted. Pianificazioni con calendari festivi, workflow visuali, log in tempo reale, Vault cifrato AES-256-GCM, governance RBAC granulare e audit log verificabile — progettato per partire su un solo server e scalare a un cluster ad alta disponibilità.

[Inizia subito](operations/deployment-and-scaling.md){ .md-button .md-button--primary }
[Riferimento API](api-reference.md){ .md-button }

</div>

```bash
git clone https://github.com/salvo8519/cronforge.git && cd cronforge && npm install && npm run dev
```

Ogni azienda dipende ogni giorno da decine di processi operativi ricorrenti: esportazioni contabili dall'ERP, scambio di file ordini e fatture via SFTP con banche o fornitori, invio di report direzionali via email, archiviazione di documenti, sincronizzazione di database e controlli notturni di sistema. Nella pratica, questi flussi finiscono sparsi su server non documentati, script manuali o strumenti scollegati: quando un processo si blocca nessuno se ne accorge finché non chiama un cliente o un responsabile, le credenziali restano scritte in chiaro e gli audit di conformità diventano un problema.

**CronForge** risolve questa frammentazione portando tutte le automazioni aziendali e IT in **un unico pannello di controllo self-hosted**, strutturato con la chiarezza di un ERP enterprise (**Operazioni**, **Governance** e **Sicurezza**). I team dispongono di modelli pronti all'uso che coprono circa l'80% delle automazioni aziendali più comuni, calendari intelligenti con festività e finestre di esclusione, monitoraggio in tempo reale, ripristino immediato dei fallimenti, cassaforte cifrata per le credenziali e registro di audit verificabile — mantenendo il 100% della sovranità sui dati e zero costi SaaS per singola esecuzione.

### Cosa Permette di Fare CronForge

<div class="grid cards cf-features" markdown>

-   __Centralizzare e Standardizzare le Automazioni__

    ---

    Sostituisce `crontab` sparsi e script fragili con un unico catalogo governato, completo di cronologia versioni, confronto modifiche e ripristino in un clic.

-   __Pianificare Secondo i Calendari Aziendali Reali__

    ---

    Configura le frequenze con costruttore guidato o sintassi cron, saltando automaticamente festività nazionali (`IT`, `EU`, `US`) e finestre di blocco personalizzate, con regole chiare di recupero (`SKIP`, `RUN_ONCE`, `CATCH_UP`) in caso di fermo server.

-   __Orchestrare Flussi Multi-Fase__

    ---

    Collega visivamente processi dipendenti tra loro (es. *Export ERP → Archiviazione → Invio SFTP → Email di conferma*), passando dati strutturati tra uno step e il successivo senza mai esporre segreti.

-   __Monitorare in Diretta e Ripristinare gli Errori__

    ---

    Osserva i log in streaming live, ricevi notifiche firmate in caso di anomalia e riesegui i job falliti singolarmente o in blocco dalla coda fallimenti (DLQ).

-   __Proteggere le Credenziali e Dimostrare la Conformità__

    ---

    Custodisce password, token e chiavi in un Vault cifrato con oscuramento automatico nei log (`***REDACTED***`), definisce chi può accedere a ogni modulo tramite la Matrice Ruoli e certifica ogni operazione in un Audit Log antimanomissione.

</div>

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

![CronForge — Tour Animato della Piattaforma](assets/cronforge-demo.gif)

*Panoramica completa del pannello di controllo ERP di CronForge: Dashboard live, catalogo Job, costruttore Schedule, log in diretta, Matrice Ruoli RBAC, Cluster HA e verifica crittografica dell'Audit.*

### Schermata Principale — Dashboard

![CronForge — Dashboard Principale](assets/screen-dashboard.png)

<p><em><strong>Dashboard</strong> — Visibilità immediata su job attivi, affidabilità 24h, fallimenti aperti, prossime esecuzioni, andamento recente e barra di navigazione ERP collassabile su tre pilastri (<strong>Operazioni</strong>, <strong>Governance</strong>, <strong>Sicurezza</strong>).</em></p>

### Le Sezioni Principali in Breve

<div class="grid cards cf-features" markdown>

-   ![Catalogo Job e Connettori Nativi](assets/screen-jobs.png)

    __1. Job — Catalogo Automazioni e Connettori__

    Catalogo unificato per script Bash, Python, Node.js, PowerShell, chiamate HTTP, container e connettori nativi (`SFTP`, `Email/SMTP`, `Archivi ZIP/TAR.GZ`) con cronologia versioni e vista DAG.

-   ![Costruttore Schedule, Festività e Finestre di Esclusione](assets/screen-schedule.png)

    __2. Schedule — Festività e Finestre di Blocco__

    Costruttore visuale e tester cron con calendari festivi nazionali (`IT`, `EU`, `US`), finestre di esclusione personalizzate, policy misfire e anteprima immediata delle prossime 5 esecuzioni.

-   ![Esecuzioni e Log in Diretta](assets/screen-runs.png)

    __3. Esecuzioni — Log Live e Tracciabilità__

    Storico completo delle esecuzioni affiancato da un terminale live in streaming SSE con ID di trace OpenTelemetry, ricerca nei log, riesecuzione rapida e download `.txt`.

-   ![Matrice di Responsabilità Ruoli RBAC](assets/screen-roles.png)

    __4. Ruoli — Matrice di Responsabilità RBAC__

    Governance granulare degli accessi per creare ruoli personalizzati e definire chi può leggere, modificare, eseguire o eliminare risorse in ogni modulo aziendale.

-   ![Vault Segreti Cifrati AES-256-GCM](assets/screen-secrets.png)

    __5. Segreti — Vault Cifrato AES-256-GCM__

    Cassaforte cifrata con chiavi versionate KMS per password, token e credenziali SFTP/SMTP, con oscuramento automatico `***REDACTED***` in tutti i log.

-   ![Audit Log Antimanomissione SHA-256 e Merkle](assets/screen-audit.png)

    __6. Audit — Registro Verificabile Antimanomissione__

    Registro immutabile delle operazioni concatenato con hash `SHA-256` e sigillato in batch **Merkle**, con verifica crittografica dell'integrità in un solo clic.

</div>

## Perché è Rilevante a Livello Architetturale

Oltre alla semplicità d'uso da ERP, CronForge è progettato come un **sistema distribuito pronto per ambienti enterprise**, non come un semplice wrapper di cron:

- **Architettura Elastica e Scomponibile per Ruoli**: La stessa codebase TypeScript parte zero-config su una singola macchina oppure si suddivide in nodi scalabili indipendenti (`api`, `scheduler`, `worker`) coordinati da leader election su PostgreSQL e code persistenti NATS JetStream.
- **Sicurezza Defense-in-Depth**: Integra cifratura envelope (`AES-256-GCM` + rotazione chiavi `HKDF-SHA256`), aggiornamenti agent firmati asimmetricamente con **Ed25519**, Mutual TLS (`mTLS`), protezione SSRF IPv4/IPv6, isolamento filesystem anti-symlink con `realpath` e catena di audit ancorata con alberi Merkle.
- **Integrazione Enterprise System-to-System Senza Lock-In**: Supporta dispatch asincrono idempotente (`Idempotency-Key`), macchina a stati versionata dei risultati (`cronforge.result.v1` Pull + ACK), scambio di artefatti pesanti con pattern **Claim-Check** su S3 tramite URL pre-firmati, **Transactional Outbox** e sink eventi pluggabili per **NATS JetStream** o **Kafka / Redpanda**.
