# CLAUDE.md — working agreement for this repository

Offline-first dental clinic management desktop app for a practice in Tunisia (Electron + React + encrypted SQLite, Fastify sync server). Read this file first in every session.

## Session protocol

1. Read this file, `ROADMAP.md`, `TASKS.md`, and `docs/OPEN_QUESTIONS.md`.
2. `git log --oneline -20`; check open PRs/issues (`gh api repos/ChirazBel/dental-clinic-management/pulls`).
3. `npm ci && npm test` — start from green.
4. Pick the highest-priority open task of the current phase. Do not start a phase before the previous phase's P0 tasks are done.
5. Plan → implement → test → docs → update `TASKS.md`/`ROADMAP.md`/`CHANGELOG.md` → commit → push to a feature branch → open/update a PR.
6. Never push to `main`, never merge your own PR, never claim tests passed without running them, never mark unfinished work done.

## Commands

| Command | What |
|---|---|
| `npm ci` | Install (Node ≥ 22.12, see `.nvmrc`) |
| `npm run dev` | Desktop app with hot reload |
| `npm run demo` | Desktop app on an invented clinic in `.demo/` (`-- --new` makes it again around today) |
| `npm run dev:server` | Sync server (needs `DCM_SYNC_ALLOW_INSECURE_HTTP=1 DCM_SYNC_HOST=127.0.0.1` for local HTTP) |
| `npm test` | All unit/integration/component tests (Vitest projects) |
| `npm run test:e2e` | Builds and runs Electron E2E tests (on Linux: `xvfb-run -a npm run test:e2e`) |
| `npm run lint` / `npm run typecheck` / `npm run format` | Quality gates (CI runs all) |
| `npm run package:dir -w @dcm/desktop` | Unpacked app build (smoke test) |

Linux dev machines without a keyring: set `DCM_INSECURE_DEV_KEYSTORE=1` (unpackaged builds only). `DCM_DATA_DIR` isolates data for tests.

## Architecture in one minute

- `packages/shared` — pure domain primitives (money, teeth, ids, HLC, sync contract). No Node/DOM APIs.
- `packages/i18n` — catalogues `locales/{fr,ar,en}` + formatting. French is the key source of truth.
- `apps/desktop/src/main` — database, services, IPC. `src/preload` — bridge only. `src/renderer` — React UI, **never** imports Node/Electron/DB (lint-enforced). `src/shared/ipc.ts` — the only contract between them.
- `apps/sync-server` — Fastify; Phase 6 implements the protocol.
- Details: `docs/ARCHITECTURE.md`.

## Non-negotiable rules

- **No real patient data** anywhere: tests, fixtures, screenshots, logs, issues. Synthetic data only.
- **No patient data to external services**, including AI services, CDNs, telemetry. No runtime network calls except the sync client.
- Every write to a synchronised table goes through `recordChange()` in the same transaction.
- Clinical and financial data: never last-write-wins. Financial records and clinical notes are append-only; corrections are new records.
- Money is integer millimes (`@dcm/shared` money helpers). Never floats.
- Teeth are FDI codes internally. Display notation is a preference.
- Dates stored UTC ISO; displayed in Africa/Tunis via `@dcm/i18n`.
- Every UI string in all three catalogues; logical CSS properties only (`ms/me/ps/pe/start/end`); see `docs/INTERNATIONALIZATION.md`.
- Validate all IPC input with zod in the main process; return `IpcResult` error codes, never stack traces.
- Logs and audit details contain ids and field names, never data values.
- Migrations are forward-only; never edit a released migration.
- New dependencies need a stated architectural reason in the PR (and `docs/ARCHITECTURE.md` ADR table if significant).
- No nonfunctional buttons: unbuilt modules show the `PlannedModulePage`.
- Legal questions are not answered by engineering: record them in `docs/OPEN_QUESTIONS.md`.

## Conventions

- TypeScript strict (incl. `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). ESM everywhere.
- Tests next to code (`*.test.ts[x]`); renderer tests use `// @vitest-environment jsdom`.
- Commit messages: imperative summary, body explaining why.
- Branches: `claude/<topic>` or as instructed by the session.
