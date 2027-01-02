# System architecture

## 1. Overview

```
 Clinic LAN
 ┌───────────────────────────┐   ┌───────────────────────────┐   ┌───────────────────────────┐
 │ Reception (Windows)       │   │ Dentist's office (macOS)  │   │ Administration (Windows)  │
 │ ┌───────────────────────┐ │   │ ┌───────────────────────┐ │   │ ┌───────────────────────┐ │
 │ │ Renderer (React)      │ │   │ │ Renderer (React)      │ │   │ │ Renderer (React)      │ │
 │ │  sandboxed, no Node   │ │   │ │                       │ │   │ │                       │ │
 │ └──────────┬────────────┘ │   │ └──────────┬────────────┘ │   │ └──────────┬────────────┘ │
 │   preload bridge (typed)  │   │            │              │   │            │              │
 │ ┌──────────┴────────────┐ │   │ ┌──────────┴────────────┐ │   │ ┌──────────┴────────────┐ │
 │ │ Main process (Node)   │ │   │ │ Main process          │ │   │ │ Main process          │ │
 │ │ services, RBAC, audit │ │   │ │                       │ │   │ │                       │ │
 │ │ outbox / inbox        │ │   │ │                       │ │   │ │                       │ │
 │ │ SQLite (encrypted)    │ │   │ │ SQLite (encrypted)    │ │   │ │ SQLite (encrypted)    │ │
 │ └──────────┬────────────┘ │   │ └──────────┬────────────┘ │   │ └──────────┬────────────┘ │
 └────────────┼──────────────┘   └────────────┼──────────────┘   └────────────┼──────────────┘
              │ HTTPS (TLS 1.2+, device certificates / tokens)                │
              └──────────────────────────┬─────────────────────────────────────┘
                              ┌──────────┴──────────┐
                              │ Clinic sync server  │  Fastify + PostgreSQL
                              │ event log, devices  │  on a clinic machine/NAS
                              └─────────────────────┘
```

- Each workstation is a complete, independent system with its own encrypted database.
- The sync server stores and relays an append-only log of change events. It is never needed for day-to-day work; if it is down, workstations continue and catch up later.
- There is no shared database file and no direct workstation-to-workstation connection.

## 2. Repository layout

npm workspaces monorepo:

| Path | Package | Role |
|---|---|---|
| `packages/shared` | `@dcm/shared` | Domain primitives used everywhere: money (TND millimes), tooth numbering (FDI/Universal/Palmer), UUIDv7, hybrid logical clock, sync event contract and conflict policies. No Node/DOM dependencies. |
| `packages/i18n` | `@dcm/i18n` | Translation catalogues (`locales/{fr,ar,en}/*.json`), language metadata (direction, Intl locale), date/number formatting in Africa/Tunis. |
| `apps/desktop` | `@dcm/desktop` | Electron application: `src/main` (Node: database, services, IPC), `src/preload` (bridge), `src/renderer` (React UI), `src/shared` (IPC contract). |
| `apps/sync-server` | `@dcm/sync-server` | Fastify clinic synchronisation server (skeleton in Phase 1; protocol in Phase 6). |
| `scripts` | — | Repository tooling run with Node: CI gates such as the npm audit gate (`audit-gate.mjs`, allow-list `.github/audit-allowlist.json`), tested by its own Vitest project. |

Workspace packages are consumed as TypeScript source and bundled by Vite/electron-vite (desktop) or run with `tsx` (server), so there is no separate build step for libraries.

## 3. Desktop process model and security boundaries

| Process | Trust | Can access |
|---|---|---|
| Main | Trusted | Filesystem, database, OS key protection, network (sync only) |
| Preload | Bridge | Only `ipcRenderer.invoke` on whitelisted channels; exposes `window.dcm` |
| Renderer | Untrusted by design | DOM only. `contextIsolation`, `sandbox`, no `nodeIntegration`, strict CSP in production |

Rules:

1. The renderer never imports Node, Electron, the database or `src/main` (enforced by ESLint `no-restricted-imports`).
2. Every IPC call goes through `src/shared/ipc.ts`. The main process (`ipc-dispatch.ts`) accepts only registered channels, only from the top-level frame of an application window on a trusted URL (`security/navigation.ts`), then checks the session of that window and the route's declared access (public / setup / anonymous / session / permission, optionally with re-authentication within 5 minutes), and only then the arguments against the channel's zod tuple. Every channel's access is pinned by a generated matrix test (`ipc-authorization.test.ts`).
9. Sessions (Phase 2): login sessions exist only in the main process, bound to the web contents of the window that logged in (`services/session-manager.ts`); the renderer holds no token. Permissions are re-read from the database on every call. The session locks after 5 minutes of system idle time, on the OS lock screen and on sleep, and ends after 12 hours. Passwords are hashed with Argon2id (`security/passwords.ts`); the recovery code wraps the backup master key (`security/recovery-code.ts`).
3. Errors cross the bridge as stable codes (`IpcResult`), never as stack traces or data.
4. Navigation, new windows (including hand-off to the system browser), webviews and permission requests are denied (`security/hardening.ts`).
5. The renderer is served from its own origin `app://renderer/` (`security/app-protocol.ts`), never from `file://`. Web contents cannot make network requests or read local files: the main process cancels every request that is not on that origin (`isAllowedRequestUrl`), behind the CSP. Only the main-process sync client (Phase 6) may use the network. Spell-checking uses only the OS checker (Windows/macOS) so Chromium never downloads dictionaries.
6. Installed builds: no DevTools, no View menu, Electron fuses set at package time (no RunAsNode, no `NODE_OPTIONS`, no `--inspect`, asar-only with integrity validation, no extra `file://` privileges). Fuses do not cover Chromium switches, so an installed build accepts no command-line argument at all except the internal first-run key-check flag, and also refuses denylisted switches on Chromium's parsed command line; the check is the first statement of the main process (`security/launch-guard.ts`, T2.33; allowlist and launch paths in SECURITY_REVIEW §4d).
11. Key protection (T2.33): the OS store is verified, not trusted by name. A probe encrypted by safeStorage must not decrypt with any key published in Chromium's source, nor use the Linux fixed-key format (`security/os-protection.ts`); every key ciphertext written or read is inspected the same way (`security/keystore.ts`).
7. Data directory: installed builds use the OS user-data directory; development and test builds can never use it (`data-dir.ts`). Chromium's session data follows it.
8. Diagnostics: a local log of lifecycle events with codes only (`diagnostics.ts`, `logs/diagnostics.log`); no telemetry.
12. Audit and security views (Phase 2 PR 2c): the renderer receives audit entries already reduced to an allow-list of detail fields (`services/audit-review.ts`, `shared/audit-actions.ts`) and verification results as codes, counts and dates (`backup/audit-integrity.ts`); the security page is fed by one read-only channel whose values come from the enforcing constants, the database and WAL files themselves (`db/encryption-at-rest.ts`) and a live OS-protection probe (`services/security-status.ts`). Neither ever carries a hash, anchor, key or code.
10. Application modes (Phase 2 PR 2b): `normal`; `recovery` when the database cannot be used (unreadable key or database, integrity or migration failure, corrupt restore journal) — only `app:mode`, `app:restart`, `preferences:get` and the `recovery-mode:*` restore routes are served, every other channel answers `recovery_mode`; `restart_required` once a restore is staged — every channel except mode, restart and preferences answers `restart_required`. Files are chosen only in native dialogs; the renderer receives opaque per-window handles, never paths.

## 4. Layering inside the main process

```
 IPC handlers (ipc-routes.ts)   authorise (session, permission, re-auth), validate input, map errors
        │
 Application services           use cases: registerPatient, issueInvoice, recordPayment…
 (services/*)                   one DB transaction per use case
        │
 Repositories + recordChange    typed Kysely queries; every write to a synchronised table
        │                       calls recordChange() in the same transaction
 Database (db/*)                encrypted SQLite, forward-only migrations
```

`recordChange` (services/change-recorder.ts) is the single write path for synchronised data. In one transaction it: issues an HLC timestamp, validates and stores the sync event in `sync_outbox`, and appends a hash-chained audit entry. This is the transactional outbox pattern: a change exists if and only if its event and audit record exist.

## 5. Data storage

- **SQLite** via `better-sqlite3-multiple-ciphers` (SQLite 3.54 with SQLCipher-compatible encryption). N-API prebuilt binaries for Windows/macOS x64+arm64 work in both Node.js (tests) and Electron (app), so no native rebuild per Electron version.
- **Kysely** for type-safe SQL, with migrations bundled into the app (no filesystem discovery).
- Pragmas: WAL journal, `synchronous=FULL` (power-cut durability), `foreign_keys=ON`, `secure_delete=ON`, busy timeout 5 s.
- **Key management:** a random 256-bit key per installation, stored in `keystore.json` encrypted with Electron's asynchronous `safeStorage` API (DPAPI on Windows, Keychain on macOS). Key files from the deprecated synchronous API remain readable; OS-requested re-encryption is verified before an atomic replace. If the OS cannot protect the key, the packaged app refuses to start. A plaintext development key is possible only in unpackaged builds with `DCM_INSECURE_DEV_KEYSTORE=1` (Linux CI).
- **Backups and restore** (`src/main/backup/`, Phase 2 PR 2b): `snapshot.ts` (consistent encrypted snapshot, re-keyed to a random snapshot key), `format.ts` (container, formats 1 and 2), `separate-documents.ts` (documents stored once per folder for automatic backups), `extract.ts` (authenticate, extract, open and compare), `backup-service.ts` (destinations, run, verify-before-success, history, retention, schedule), `restore-service.ts` (inspect, unlock with the local BMK or the recovery code, anchor check, re-key, migrate, new device id, stage), `restore-journal.ts` (crash-safe swap at the next start, rollback), `installation.ts` (verification of a swapped-in installation), `health.ts` (dashboard state). `startup-checks.ts` runs the integrity checks and decides recovery mode. Electron glue (dialogs, relaunch, quit prompt, timers) stays in `index.ts`.
- Details: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

## 6. Synchronisation

Event-based, through the clinic server: outbox → push → server log → pull → inbox → apply or flag conflict. Policies per data class (append-only, manual-review, field-merge) are part of the shared contract. Details: [SYNCHRONIZATION.md](SYNCHRONIZATION.md).

## 7. Internationalisation

i18next with JSON catalogues per language; French is the source of truth for keys; CI checks parity and placeholders; `<html lang dir>` switches live; Tailwind logical properties make layouts mirror automatically. Details: [INTERNATIONALIZATION.md](INTERNATIONALIZATION.md).

## 8. UI

React 19, React Router (hash routing; the built renderer is served from `app://renderer/`), Tailwind CSS v4 with shadcn/ui conventions (components copied into `src/renderer/src/components/ui`, design tokens as CSS variables, light/dark), lucide icons, Inter + IBM Plex Sans Arabic bundled locally (no font CDN).

## 9. Testing strategy

| Level | Tool | Where |
|---|---|---|
| Unit | Vitest | `packages/*`, `apps/*/src/**/*.test.ts` |
| Integration (real encrypted SQLite) | Vitest (Node) | `apps/desktop/src/main/**/*.test.ts` |
| Component (jsdom) | Vitest + Testing Library | `apps/desktop/src/renderer/**/*.test.tsx` |
| End-to-end (real Electron app) | Playwright `_electron` | `apps/desktop/e2e` |
| Sync (Phase 6) | Vitest multi-device harness + PostgreSQL service in CI; fault injection | `apps/sync-server`, `packages/sync-*` |
| Cross-platform | GitHub Actions matrix: Ubuntu, Windows, macOS | `.github/workflows/ci.yml` |

Tests use synthetic data only.

## 10. Build and release

`electron-vite` builds main/preload/renderer; `electron-builder` produces NSIS (Windows) and DMG (macOS) installers on native CI runners (`release.yml`), one per platform and processor: npm installs only the native modules of the machine it runs on. Every packaging run checks that the native modules for its target are in the application (`scripts/check-native-modules.mjs`, [MACOS_INTEL.md](MACOS_INTEL.md)). Electron is pinned to an exact version. Code signing and notarisation: Phase 9.

## 11. Architecture decision records

| # | Decision | Rationale | Alternatives rejected |
|---|---|---|---|
| ADR-1 | npm workspaces monorepo | Ships with Node; best compatibility with electron-builder's dependency collection (pnpm needs hoisting workarounds) | pnpm, Nx/Turborepo (unneeded complexity at this size) |
| ADR-2 | electron-vite for builds | One Vite-based config for main, preload and renderer; fast HMR | Hand-written Vite/esbuild configs, Electron Forge |
| ADR-3 | Kysely + hand-written migrations instead of Prisma | Prisma's query engine is a separate native binary that complicates Electron packaging, and Prisma does not support SQLCipher encryption. Kysely is a thin typed query builder that works on the same encrypted connection, supports transactions explicitly and bundles cleanly | Prisma, Drizzle (viable; Kysely chosen for explicit SQL and mature SQLite dialect) |
| ADR-4 | `better-sqlite3-multiple-ciphers` | Encryption at rest is mandatory; synchronous API suits the main process; N-API prebuilds remove per-Electron rebuilds | `node:sqlite` (no encryption), SQLCipher builds needing compilation |
| ADR-5 | UUIDv7 primary keys | Offline-unique without coordination; time-ordered for index locality | Auto-increment (collides across devices), UUIDv4 (poor locality) |
| ADR-6 | Hybrid logical clocks | Wall clocks on clinic PCs drift or are changed; HLC is monotonic and causal | Wall-clock timestamps, vector clocks (heavier, unnecessary with a central server) |
| ADR-7 | Conflict policy by data class, never LWW for clinical/financial data | Legal and clinical safety: no silent overwrite | Global last-write-wins, CRDTs for everything (unsuitable for financial semantics) |
| ADR-8 | Money as integer millimes | TND has 3 decimals; floats cause rounding errors | Decimal libraries (unneeded with integers) |
| ADR-9 | FDI tooth codes as canonical identifiers | Standard used in Tunisia; display notation is a preference | Storing display labels |
| ADR-10 | Hash-chained, trigger-protected audit log | Tamper evidence even for someone with the database key | Plain log table |
| ADR-11 | Central LAN sync server (Fastify + PostgreSQL) rather than peer-to-peer | Simpler security model (one TLS endpoint, device registry), easier backup, deterministic ordering | P2P mDNS sync (complex trust, NAT/firewall issues) |
| ADR-12 | Argon2id via `@node-rs/argon2` for passwords and the recovery-code KEK | Memory-hard password hashing (OWASP recommendation); N-API prebuilt binaries per platform (no compiler on build machines), loads in Node 22 (tests) and Electron 45 (verified); async on the libuv pool. Node's built-in `crypto.argon2` exists in Electron's Node 24 but not in Node 22 used by tests and tooling | `scrypt` (built in, kept as documented fallback), `bcrypt` (72-byte limit, weaker), `argon2` npm package (node-gyp build) |
| ADR-13 | Sessions bound to web contents in the main process; permissions in code | No token can leak to or be replayed from the renderer; one authoritative permission catalogue in `@dcm/shared`, matched by a generated test against the approved matrix | Session tokens in renderer storage; permissions stored as editable database rows (deferred: custom roles, T2.30) |
| ADR-14 | Backup container v1: AES-256-GCM STREAM with a per-backup DEK under a backup master key wrapped by the recovery code; Node `crypto` only | Authenticated encryption with tamper evidence for every byte (header hash, chunk index and last flag in the AAD); streaming keeps memory flat; restorable on any computer and OS with the recovery code; no new dependency | Encrypted ZIP/7z (weak or unauthenticated modes, archive parsers), age/libsodium (new native dependency), encrypting with the OS-protected database key (lost with the computer) |
| ADR-15 | Snapshot by `VACUUM INTO` then re-key to a random snapshot key; restore re-keys again to a new local key | The cipher build does not accept cipher URI parameters for `VACUUM INTO` and has no `sqlcipher_export`; re-keying keeps the snapshot encrypted at every moment on disk, and keeps each computer's database key local | Backup API to a plaintext file (plaintext on disk), copying the live file (inconsistent with WAL, carries the source key) |
| ADR-16 | Restore staged and verified completely, then swapped in at the next start by a journal | The live database is never open while being replaced; every step is resumable or reversible after a crash; the previous files are kept until the start after a successful restore | In-place replacement while running (open handles, partial state on crash), restoring over the live file |
| ADR-17 | Recovery mode as a separate route table, authorised by the recovery code | With no readable database there are no accounts; the code already decrypts the backup, so it is the natural authorisation; the rest of the application stays unreachable | Refusing to start (no path to recovery), a support-only tool |
| ADR-20 | Audit verification on request checks the chains against anchors in backup records, a digest in each `backup.created` entry and the decrypted manifests of the newest backup files (T2.10) | Anchors only in the database can be rewritten together with the log; the encrypted backup files are the only local copies an edit of the database does not change. Reading the manifest alone keeps a verification to seconds. The limit (an attacker with the OS account can re-encrypt forged files) is accepted until Phase 6 puts anchors on the server, and mitigated by a disconnected backup disk | Verifying against database records only; decrypting whole backups (minutes); signing anchors with a key on the same computer (same attacker can sign) |
| ADR-19 | Packaged builds accept no command-line argument; OS key protection verified by a probe against Chromium's published keys (T2.33) | Fuses leave Chromium switches open, and some select a store whose key is public (`--use-mock-keychain`, `--password-store=kwallet*`) or open CDP. The app needs no command-line input, so an allowlist with a single internal entry is the smallest surface, and it acts before Electron starts a debugging handler. Trusting the backend name is not enough (a locked GNOME keyring reports `gnome_libsecret` while using the fallback), so the ciphertext itself is checked | A denylist only (Chromium has hundreds of switches); refusing by backend name only; a fuse (none exists for Chromium switches) |
| ADR-18 | First start held until the database key is verified by a new process (T2.32) | Windows persists the safeStorage key lazily; only a process that starts from what is on disk proves the next start can open the database. The pending database name makes `clinic.db` itself the proof of verification, keeping T29 strict | A setup-complete marker that allows a new key next to an unreadable database (relaxes T29); waiting a fixed time; forcing Chromium to flush (no API) |
| ADR-21 | Backup snapshots, their checks and the preparation of a restored database (T3.14) run in a `worker_threads` worker, one per task, on a read-only connection of its own (T3.12) | SQLite calls are synchronous and froze every window for seconds on a large register; WAL lets another connection read one committed state while the clinic writes; a thread keeps the database key inside the main process | Electron `utilityProcess` (the key would cross a process boundary), the asynchronous SQLite backup API (copies pages between main-thread turns, but re-keying and `integrity_check` would still block) |
| ADR-22 | PDFs are shown with PDF.js (`pdfjs-dist`, bundled in the renderer), drawn on a canvas, with its JavaScript decoders instead of WebAssembly (T3.6) | FR-PAT-5 and FR-DOC-1 need PDFs in the application, and Chromium's own viewer is a plugin in a frame: it would need `frame-src`, `object-src` and `plugins` opened in the renderer that shows patient data. PDF.js needs no change of policy and runs in the sandbox. Its fonts, character maps and decoders (about 3 MB) are copied into the application by the Vite configuration, so nothing is loaded from the network | Chromium's PDF viewer (weaker policy, offers scripts, links, printing and saving in clear); opening the file in another program (a decrypted copy on disk); converting PDFs to images in the main process (a parser of untrusted files with full privileges) |
| ADR-23 | One random key per document, in a local table of the encrypted database (T3.6) | A restored database gets a new key, so files must not depend on it (PHASE2_PLAN §6.2). Separate keys mean that no nonce is ever shared between files, that a file can be destroyed by deleting its key (Q-L2), and that backups copy files without decrypting them | One key for all documents; a key derived from the database key (unreadable after a restore); storing files inside SQLite (every snapshot would copy, re-key and check gigabytes) |
| ADR-24 | Automatic backups keep each document once per backup folder, named by the SHA-256 of its encrypted file; manual backups stay one complete file (T3.15) | Up to 23 automatic backups are kept: complete copies would need 23 times the size of the documents. Documents never change, their files are already encrypted with their own keys, and the authenticated manifest of each backup pins their digests, so the folder needs no trust and no index. Nothing is ever deleted from it: documents are append-only, so there is almost nothing to gain, and a backup moved away, or made by another computer, cannot be broken. Every automatic backup reads all of them back and repairs them from the computer; a manual backup does not depend on the folder | Complete copies with a warning (needs very large disks); reference counting or cleaning of the folder (a mistake destroys old backups); hard links (not on FAT32, exFAT or network folders); incremental chains (one damaged link breaks the later ones) |
