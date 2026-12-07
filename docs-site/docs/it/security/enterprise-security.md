# Sicurezza Enterprise e Defense-in-Depth

CronForge è progettato secondo un approccio **zero-trust e defense-in-depth**, adatto ad ambienti aziendali regolamentati e progetti di consulenza ad alta criticità. Ogni controllo di sicurezza critico è presidiato da test PoC automatizzati in `tests/security-audit-regression.test.ts`.

## Livelli dell'Architettura di Sicurezza

| Livello | Meccanismo | Dettaglio Ingegneristico |
|---|---|---|
| **Vault Crittografico e KMS** | `AES-256-GCM` + `HKDF-SHA256` | Envelope encryption con chiavi master versionate (`kms_keys`), rotazione atomica a zero-downtime e sotto-chiavi HKDF isolate per dominio per le firme dei callback asincroni. |
| **Autenticazione e MFA** | `scrypt` + TOTP + OIDC PKCE/JWKS | Hash `scrypt` con salt per utente, sessioni `HttpOnly`/`SameSite=Lax`, TOTP MFA RFC 6238 con codici di recupero, SSO OIDC con verifica firme JWKS e API key con scope granulari. |
| **Protezione CSRF e Sessioni** | Doppio Livello | Le richieste mutanti autenticate tramite cookie richiedono sia `X-CSRF-Token` sincronizzato sia verifica `X-Requested-With`, insieme alla gestione globale `401` nella SPA. |
| **Autorizzazione (RBAC)** | Matrice Ruoli Personalizzabile | Controlli granulari dei permessi su ogni endpoint API, incluso il gating stretto `secrets:read` sulla diagnostica dei connettori e la creazione di ruoli enterprise personalizzati. Vedi [Matrice Ruoli e Permessi RBAC](../generated/rbac-matrix.md). |
| **Isolamento SSRF ed Egress** | Guard DNS + IPv4/IPv6 | Blocca loopback, reti private RFC 1918, link-local, NAT64, IPv4-mapped IPv6 (`::ffff:a9fe:a9fe`) ed endpoint metadata cloud (`169.254.169.254`, `fd00:ec2::254`, `100.100.100.200`). Impone `redirect: 'manual'` sulle chiamate interne S3/webhook e rimuove `Authorization`/`Cookie` nei redirect cross-origin. |
| **Isolamento Filesystem e Container** | Mount Allowlist + Protezione Symlink | I bind mount host-container sono validati contro una allowlist esplicita usando `fs.realpathSync` per impedire symlink escape verso `/etc`, `/root`, `/proc` o socket Docker/Podman. |
| **Trust dei Remote Agent** | Enrollment Monouso + mTLS + Ed25519 | Gli agenti si registrano con token monouso a scadenza sotto rate limiting, supportano pinning del fingerprint **Mutual TLS (`mTLS`)** e verificano firme asimmetriche **Ed25519** sui manifest di release. |
| **Compliance Antimanomissione** | Catena Hash SHA-256 + Merkle | Ogni azione sensibile è registrata in un Audit Log immutabile concatenato via SHA-256 con ancoraggio periodico Merkle-root e snapshot di backup cifrati. |
| **Mascheramento dei Segreti** | Redaction Ricorsiva a Runtime | I segreti del Vault vengono oscurati ricorsivamente da stream SSE live, log persistiti, payload XCom e risposte di test dei connettori nativi prima di qualsiasi salvataggio o invio. |

## Ciclo di Vita delle Chiavi Crittografiche

```mermaid
flowchart LR
  MK["CRONFORGE_MASTER_KEY<br/>(Entropia Root 256-bit)"] -->|HKDF-SHA256<br/>info: vault-vN| DEK["Chiavi Data Encryption Versionate<br/>(tabella kms_keys)"]
  MK -->|HKDF-SHA256<br/>info: callback-hmac-v1| CBK["Chiave Callback Isolata per Dominio<br/>(Firme Webhook Asincroni)"]
  DEK -->|AES-256-GCM<br/>IV Casuale 96-bit + Auth Tag| SEC["Segreti Vault Cifrati<br/>e Snapshot Backup Cifrati"]
```

La rotazione tramite `POST /api/v1/security/kms/rotate` genera una nuova versione di chiave e ricifra atomicamente le voci attive del Vault all'interno di una transazione database, senza esposizione in chiaro né fermo servizio.

## Copertura Automatizzata dei Test PoC di Sicurezza

1. **Bypass SSRF via IPv4-Mapped IPv6**: Verifica che `http://[::ffff:169.254.169.254]/latest/meta-data` ed equivalenti esadecimali siano bloccati prima dell'apertura del socket.
2. **Symlink Mount Escape**: Crea un symlink dentro una directory consentita verso `/etc/passwd` e verifica il rifiuto da parte di `validateContainerMountPath()`.
3. **Redirect Hijack su Garage S3**: Conferma che risposte `302` dagli endpoint S3 vengano bloccate anziché seguite esponendo firme AWS SigV4.
4. **Privilege Escalation su Diagnostica Connettori**: Conferma che utenti privi di `secrets:read` non possano estrarre segreti via endpoint SFTP/SMTP e che gli errori oscurino eventuali valori sensibili.
5. **Isolamento Chiave Callback**: Conferma che le firme dei callback utilizzino una sotto-chiave HKDF distinta dal materiale crittografico del Vault.
6. **Protezione Brute-Force Enrollment Agenti**: Conferma l'attivazione del throttling HTTP `429` su tentativi ripetuti di registrazione con token invalidi.

## Reference Auto-Generate Correlate

- [Matrice Ruoli e Permessi RBAC](../generated/rbac-matrix.md)
- [Variabili di Ambiente](../generated/environment-variables.md)
- [API Interattive (Scalar)](../api-reference.md)
