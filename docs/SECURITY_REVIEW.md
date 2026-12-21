# Security review and threat model

**Status:** Phase 1 baseline. Re-reviewed at the end of every phase and fully in Phase 9.
**Important:** this document is an engineering analysis, not legal advice. Nothing here establishes compliance with Tunisian law; the questions in §6 must be answered by a qualified Tunisian legal professional and/or the INPDP before real patient data is used.

## 1. Assets

| Asset | Sensitivity |
|---|---|
| Clinical data: medical history, allergies, odontogram, notes, treatment plans, images | Health data — highest |
| Patient identity and contact data, CIN, insurance numbers | Personal data — high |
| Financial records: invoices, payments, balances | High (integrity critical, tax) |
| Credentials, database keys, device keys, backup passphrase | Critical |
| Audit log | High (integrity) |
| Availability of the system during clinic hours | High |

## 2. Actors and trust boundaries

Actors: authorised staff (dentist, assistant, receptionist, administrator); curious or malicious insider; thief of a laptop/PC/backup disk; malware on a workstation; attacker on the clinic LAN/Wi-Fi; compromised software dependency; remote attacker (only if remote sync is enabled).

Boundaries: renderer ↔ main process (IPC); application ↔ disk (encryption); workstation ↔ sync server (TLS + device auth); clinic ↔ internet (none by default); build pipeline ↔ shipped binaries.

## 3. Threat model (STRIDE)

| # | Threat | STRIDE | Mitigation | Status |
|---|---|---|---|---|
| T1 | Stolen PC or disk: attacker reads the database file | I | SQLCipher encryption, random 256-bit key, key wrapped by OS (DPAPI/Keychain); app refuses to run without OS protection | **Done (P1)** |
| T2 | Attacker copies DB + key file to another machine | I | Key file only decryptable by the same OS user on the same machine | **Done (P1)** |
| T3 | Stolen backup disk | I | Backups encrypted with key from recovery passphrase | P2 |
| T4 | Unauthorised staff member views clinical data | I/E | Individual accounts, RBAC enforced in main process (not UI only), least privilege default matrix (Q-L6) | P2 |
| T5 | Unattended unlocked workstation | S/I | Inactivity auto-lock, quick re-auth, session expiry | P2 |
| T6 | Password guessing | S | Argon2id (memory-hard), lockout with backoff, password policy | P2 |
| T7 | XSS / injected content in renderer escalates to OS | E | contextIsolation, sandbox, no nodeIntegration, strict CSP (meta + header), renderer on its own `app://renderer` origin, typed IPC whitelist, sender check (top-level frame of an app window on the trusted origin), strict argument schemas, React escaping | **Done (P1, review 2)** |
| T8 | Renderer navigated to remote content / new windows / external sites | E/I | Navigation, redirects, webviews blocked; `window.open` denied outright (no hand-off to the system browser); every http(s) request from web contents cancelled in the main process; permissions denied | **Done (P1, review)** |
| T9 | SQL injection | T/I | Kysely parameterised queries only; no string-built SQL with user input | **Done (pattern), reviewed per PR** |
| T10 | Silent overwrite of clinical/financial data via sync | T | Conflict policies (append-only/manual-review/field-merge), no LWW for clinical/financial data, enforced by schema and contract tests | Contract done (P1); engine P6 |
| T11 | Tampering with history (edit/delete audit entries or payments) | T/R | Per-device hash-chained audit log; triggers forbid UPDATE/DELETE; modification, middle deletion and splicing detected; truncation of the newest entries detected against external anchors (anchors stored in backups P2 and on the sync server P6); append-only financial tables | **Audit done (P1)**; anchors storage P2/P6; finance P5 |
| T12 | Repudiation of clinical notes | R | Notes are append-only, attributed to the logged-in user, amendments linked; signing (Q-L7) | P4 |
| T13 | Eavesdropping/MITM on LAN sync | I/T | TLS ≥ 1.2 mandatory (server refuses to start without TLS), certificate pinning at registration, end-to-end payload encryption | Server config P1; rest P6 |
| T14 | Rogue device joins sync | S | Admin-approved device registration, per-device keys, revocation | P6 |
| T15 | Compromised sync server exposes data | I | End-to-end encrypted payloads; server stores ciphertext | P6 |
| T16 | Replay of sync events | T | event_id idempotency; signed requests with nonce/timestamp | Idempotency design P1; P6 |
| T17 | DoS on sync server (large/many requests) | D | Body limit (1 MiB, done), batch limits, rate limits | Partial (P1) |
| T18 | Patient data leaks through logs, crash reports, analytics | I | No telemetry/analytics; logs contain codes not data; server logger redacts bodies and auth headers; audit details hold field names only (tested) | **Done (P1)**, enforced in review |
| T19 | Data sent to third parties (fonts CDN, spellcheck dictionaries, AI services) | I | Fonts bundled; Chromium spellcheck dictionary download disabled (OS checker only on Win/macOS); no external services; no patient data to AI services | **Done (P1)** |
| T20 | Malicious/compromised npm dependency | T/E | Lockfile, `npm ci`, minimal dependencies, Dependabot/audit in CI, review of new deps (ADR rationale required) | Partial; Dependabot P2 |
| T21 | Tampered installer | T | Code signing (Authenticode), macOS notarisation, hardened runtime | P9 |
| T22 | Loss of the database key (OS reinstall) → data unavailable | D | Recovery via encrypted backup + passphrase; re-sync from server | P2/P6 |
| T23 | Power cut corrupts the database | D/T | WAL + `synchronous=FULL`; integrity check at startup; backups | **Done (P1)**; checks P2 |
| T24 | Two app instances write the same DB | T | Single-instance lock | **Done (P1)** |
| T27 | Local attacker abuses debugging entry points of the installed app (ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect, DevTools, modified app.asar) | E/T | Electron fuses disable RunAsNode, NODE_OPTIONS and inspect flags, enforce asar-only loading with integrity validation; DevTools and View menu removed from packaged builds | **Done (P1, review)**; verified at package time, launch tested in CI |
| T28 | Development build on a clinic computer opens the production database | I/T | Unpackaged builds use a separate `(Development)` data directory; `DCM_DATA_DIR` and the development key store are ignored by packaged builds (packaged launch test proves it) | **Done (P1, review)** |
| T29 | Lost key file next to an existing database leads to a silently regenerated key | D | Startup stops with `key_missing_for_existing_database`; recovery via backup | **Done (P1, review)** |
| T30 | A database restored or copied onto a second computer keeps the first computer's device id, so two devices sync under one identity | T | Restore procedure must issue a new device identity and register it; sync server rejects a device id seen from two installations | P2 (restore), P6 (server) |
| T31 | A workstation whose clock is far ahead produces timestamps other devices reject (HLC drift limit), blocking its sync | D | Server compares device time at each sync and alerts; local warning; documented recovery | P6 |
| T25 | Sensitive data remains after deletion | I | `secure_delete=ON`; retention module with documented destruction (Q-L2) | Pragma done; module P7 |
| T32 | Renderer or a local HTML file reads local files (key file, database) through `file://` | I | Renderer served from `app://renderer` with a handler confined to the renderer build; `grantFileProtocolExtraPrivileges` fuse disabled; every `file://` request from web contents cancelled; no `file://` URL is trusted for navigation or IPC | **Done (P1, review 2)**; E2E proves the key file cannot be fetched |
| T33 | Database key leaks through error messages, logs or IPC | I | Key validated as 64 hex digits before use; driver errors replaced; no error `cause`; startup failures logged as codes; diagnostic log redacts non-identifiers and key-like values; IPC context carries only the protection mode | **Done (P1, review 2)**, tested |
| T26 | Dev/test environments contain real patient data | I | Synthetic data only; tests create temp DBs; `.gitignore` excludes DBs/keys; development key mode impossible in packaged builds | **Done (P1)** |

## 4. Controls implemented in Phase 1 (verifiable)

- Encryption at rest and wrong-key rejection: `apps/desktop/src/main/db/connection.test.ts`.
- OS-protected key, refusal without OS protection, no downgrade to dev key: `security/keystore.test.ts`; packaged build refusal verified manually on Linux without keyring.
- Tamper-evident audit log: `services/audit.test.ts`.
- Transactional outbox atomicity, append-only enforcement, no values in audit: `services/change-recorder.test.ts`.
- IPC input validation: `services/preferences.test.ts`; trusted-origin and sender checks: `security/navigation.test.ts`; unauthorised senders, unknown channels, extra arguments, error redaction: `ipc-dispatch.test.ts`.
- `app://` handler confinement: `security/app-protocol.test.ts`; renderer cannot fetch the key file or traverse out of its directory: `e2e/app.spec.ts`.
- Key validation and no key in errors: `db/connection.test.ts`, `security/keystore.test.ts`, `services/system-status.test.ts`; diagnostic log redaction: `diagnostics.test.ts`.
- Async safeStorage migration: legacy key file, OS re-encryption, failed re-encryption, unreadable ciphertext (`security/keystore.test.ts`); real legacy key file on Windows/macOS (`e2e/app.spec.ts`).
- Renderer isolation (no `require`/`process`, only the bridge): `e2e/app.spec.ts`.
- Sync server TLS requirement and body limit: `apps/sync-server/src/app.test.ts`.

## 4b. Controls implemented in Phase 2 PR 2a (verifiable)

- Passwords: Argon2id (m=64 MiB, t=3, p=1), NFC normalisation, 12-character policy accepting Arabic/accented text, common-password list, username/clinic-name and repetition checks: `security/passwords.test.ts`. No plaintext password in tables, outbox or audit; no hash in audit: `services/accounts.test.ts` (S1).
- Same answer for unknown user, wrong password and disabled user, with a full hash computed in every case; lockout after 5 failures with doubling delays (1, 2, 4 … 30 min) persisted per username, administrator unlock: `services/accounts.test.ts`, `ipc-routes.test.ts` (S2, S3).
- Permission enforcement in the main process on every call, deny by default; every channel's access pinned and every channel × principal outcome checked against the approved matrix, including locked sessions, multi-role owner and assistant options: `ipc-authorization.test.ts` (S4). Mutation-checked: removing the permission check makes it fail.
- Role/disable changes take effect on the next call; last-administrator and self-demotion invariants; assistant options limited to the allow-list; receptionist never holds `clinical.*`: `services/accounts.test.ts`, `ipc-routes.test.ts`, `@dcm/shared` permissions tests (S5, S5b).
- Setup channels refuse once any account exists; concurrent first-administrator creation yields exactly one: `ipc-routes.test.ts` (S6).
- Idle lock (5 min), OS lock screen and sleep, 12-hour maximum; locked sessions refuse data channels and the lock screen renders nothing of the previous page; re-authentication for role changes, password resets, assistant options and recovery-code rotation: `ipc-routes.test.ts`, `App.test.tsx`, `e2e/app.spec.ts` (S7, S8).
- Refused permission checks are audited (`auth.denied`, ids and codes only); recovery code never stored, logged or audited; password and recovery code absent from the diagnostic log and the database file bytes: `ipc-routes.test.ts`, `services/recovery.test.ts`, `e2e/app.spec.ts` (S9 partial).
- Recovery code: 125 bits, per-group check characters, forgiving input (Arabic-Indic digits, O/0, I/L/1); AES-256-GCM key wrap bound to the key id; administrator reset throttled: `security/recovery-code.test.ts`, `services/recovery.test.ts`.

## 4a. Approved role and permission matrix (Phase 2)

Four roles: dentist, dental assistant, receptionist, administrator. The authoritative matrix, with
the dental assistant's configurable clinical options, is [PHASE2_PLAN.md §3.4](PHASE2_PLAN.md);
the code (`@dcm/shared` permissions) and the generated matrix test must match it. Summary:
receptionists have no access to medical history, allergies, odontograms, clinical notes, plans or
clinical documents; administrators have no access to patient or clinical data; finance reports,
user administration and backups are never granted to the dental assistant. Approved by the clinic
owner on 2026-12-21; legal confirmation (Q-L6) is still required before real data.

## 5. Known gaps (tracked in TASKS.md)

Authentication and permissions exist since PR 2a, but real patient data stays disabled until the security and Tunisian legal reviews (Q-L6). No backup yet (PR 2b): until then a disk failure loses all data, which the dashboard shows to every user. Installers unsigned. Sync not implemented. Dev-only advisories in electron-builder's dependency tree (`tar`, `glob`, `minimatch`) — build machines only, not shipped.

Additional findings of the Phase 1 pre-merge review that remain open:

- Resolved in review 2: the keystore uses the asynchronous `safeStorage` API (T1.25); the renderer is served from `app://` and the `grantFileProtocolExtraPrivileges` fuse is disabled (T1.22); the stdout test marker is replaced by the diagnostic log (T1.24).
- Resolved in PR 2a: IPC is now authorised per session and per permission (T1.26, T2.5).
- Resolved in the PR 2a verification pass (was: password hashes in the sync outbox). Exposure was limited to the workstation: every `user_credential` create/update wrote the Argon2id PHC string into the `sync_outbox` payload, inside the encrypted database. Nothing was ever transmitted, because the sync client does not exist yet. The risk was that the hash would leave the workstation as soon as Phase 6 sent outbox events. A hash is offline-crackable by whoever obtains it (sync server, backup of the server, network observer without end-to-end encryption), and Argon2id only slows that down. Now `user_credential` is a **local-only** entity (`LOCAL_ONLY_ENTITIES` in `@dcm/shared`): its changes are versioned and audited (field names only) but never written to the outbox. The sync contract (`SyncEventSchema`) rejects any event for a local-only entity, and any payload carrying secret material, whatever the entity: fields such as `password_hash`, `password`, `recovery_code`, `wrapped_key`, `*_secret`, and any `$argon2`/scrypt/bcrypt hash string anywhere in the payload. Tests pin the list, check every credential operation, and were mutation-checked. Removing the guard makes them fail, and even with the list emptied the contract still refuses the event. Synchronising accounts between workstations requires an explicitly reviewed end-to-end encrypted design first (T6.12); until then each workstation has its own credentials.
- Resolved in the PR 2a verification pass (was: recovery-code confirmation across a restart). Before the fix, issuing a code retired the previous one at once. A restart, crash or closed window between issuing and confirming a rotation therefore left the clinic with the old code (the one written down) invalid, and a new code that was never confirmed and possibly never recorded. In addition, confirming a superseded code reported success without updating any row. Now a new code stays **pending**, and the previously confirmed code stays valid, until the new one is confirmed. The confirmation then retires the old key and activates the new one in one transaction. Only the latest issued code can be confirmed, and issuing again abandons an earlier pending code. Unconfirmed codes cannot reset a password. Partial unique indexes allow at most one confirmed and one pending key. The expected confirmation is still kept in memory only, so after a restart the administrator issues a new code: during setup the wizard resumes at that step, and setup cannot complete without a confirmed code.
- macOS release builds produce x64 and arm64 DMGs on an arm64 runner, where npm installs only the host's `@node-rs/argon2` binary: the Intel build would lack it and fail at startup. Must be fixed and verified before any release (T2.31; analysis, proposed solution and test strategy in [MACOS_INTEL.md](MACOS_INTEL.md)). The packaged-app CI test now runs an Argon2id known-answer test at startup on Windows x64 and macOS arm64.
- Audit log labels for the new `auth.*` and `recovery.*` actions are not yet translated: the audit viewer (T2.10) will need them.
- On Windows, the OS encryption key that safeStorage uses is held (DPAPI-wrapped) in Chromium's `Local State` file in the data directory. Backup and restore must account for it (T2.18, to verify).
- Resolved in the PR 2a verification pass (was: requests to `redirector.gvt1.com`). A Chromium network log identified the request as `https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic`: Chromium's built-in Hunspell spell checker downloading a dictionary for the system language. That checker is used where the operating system's checker is not (Linux), and it downloads even when `webPreferences.spellcheck` is false. No application data was involved; the request revealed only the language and the use of Chromium. The built-in checker and its languages are now switched off where the OS checker is not used. Windows and macOS keep spell checking through the OS, which downloads nothing. Every E2E launch, on all three CI platforms, now records a Chromium network log and fails on any host resolution or outgoing connection. The test was mutation-checked: without the fix it fails, naming `redirector.gvt1.com` (T1.28). Its first CI run then found a second source on Windows: Chromium's proxy auto-discovery (WPAD) resolving `wpad` on the local network, which a machine on the clinic network could answer with a proxy configuration. Chromium now always connects directly (`--no-proxy-server`); the app's web contents load only `app://` resources.
- Audit anchors exist as a verification mechanism but are not yet stored anywhere outside the database (T2.16, T6.10).

## 6. Tunisian legal framework — questions for counsel

Engineering understanding (to be confirmed, not relied upon):

- **Organic Law No. 2004-63 of 27 July 2004** on the protection of personal data governs this processing. The supervisory authority is the **INPDP** (Instance Nationale de Protection des Données Personnelles). Implementing decrees (2007) set the declaration/authorisation procedures.
- Health data is treated as a sensitive category with stricter conditions; processing by health professionals bound by professional secrecy has specific provisions, and an INPDP authorisation may be required.
- Transfers of personal data abroad are restricted and require INPDP authorisation — so foreign cloud hosting must not be assumed lawful.
- The law imposes security obligations on the controller, data-subject rights (access, rectification, opposition), and limits on retention.
- Tunisia has acceded to Council of Europe Convention 108 and its additional protocol. GDPR is **not** the applicable standard and GDPR alignment does not establish Tunisian compliance.
- Professional secrecy and medical-record rules from the dentists' code of ethics and the penal code also apply.
- A new data protection law has been drafted to replace Law 2004-63; its status must be checked.

Questions requiring answers (also in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md)): Q-L1 (declaration/authorisation), Q-L2 (retention), Q-L3 (remote sync/hosting/transfer), Q-L4 (consent and information notice), Q-L5 (data-subject rights procedures), Q-L6 (staff access vs. medical secrecy), Q-L7 (legal validity of electronic records/signatures), Q-L8 (new law), Q-L9 (breach notification).

**Go-live gate:** real patient data may be entered only after (1) Q-L1, Q-L2, Q-L4, Q-L6 are answered and formalities completed; (2) Phase 2 authentication and backups are complete; (3) the Phase 9 security review is signed off.
