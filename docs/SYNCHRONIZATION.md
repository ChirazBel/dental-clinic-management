# Synchronisation architecture

**Status:** contract and local outbox implemented (Phase 1); transport, server, inbox processing and conflict review are Phase 6.

## 1. Goals and non-goals

Goals: every workstation works fully offline; changes made anywhere reach every authorised workstation when the network allows; nothing is lost or duplicated after crashes, network failures, server restarts or restores; concurrent clinical edits are never silently overwritten; financial history is immutable.

Non-goals: real-time collaborative editing; workstation-to-workstation (peer-to-peer) sync; sharing a database file.

## 2. Topology

- **Mode A — LAN (default):** a clinic sync server (Fastify + PostgreSQL) on one always-on machine in the clinic (a dedicated mini-PC or NAS; may be the administration PC). Workstations connect over HTTPS on the LAN.
- **Mode B — Remote (optional, disabled):** the same server reachable from another site through a VPN or a hosted server. Enabled only after legal approval (Q-L3); never assumes hosting outside Tunisia is lawful.

The server is a relay and durable log, not the source of truth for work in progress: each workstation holds a complete copy.

## 3. Event model

Every change to a synchronised table produces one **event** (`SyncEventSchema` in `@dcm/shared`):

```ts
{
  protocolVersion: 1,
  eventId: uuidv7,          // idempotency key
  deviceId: uuidv7,         // producing device
  userId: uuidv7 | null,
  entityType: 'patient' | 'payment' | ...,
  entityId: uuidv7,
  operation: 'create' | 'update' | 'delete',
  baseVersion: number,      // version the edit was based on (0 for create)
  hlc: '1766224800000-0003-<deviceId>',
  schemaVersion: number,
  payload: { fields: {...} }    // create: all fields; update: changed fields only (+ previous values)
}
```

**Transactional outbox.** `recordChange()` writes the domain row, the outbox event and the audit entry in one SQLite transaction (tested: rollback leaves no event and no audit entry).

**Hybrid logical clock.** Each device's HLC is persisted in `local_device.last_hlc`; it is monotonic across restarts and clock changes, and merges remote timestamps on receipt (rejecting timestamps > 5 min in the future). HLC orders events for display and tie-breaking; it is **not** used to decide clinical conflicts.

## 4. Protocol (Phase 6)

All requests over HTTPS (TLS ≥ 1.2) with device authentication (§7).

1. **Push** `POST /v1/events` — batch of up to N outbox events in `seq` order.
   Server: validates each event, inserts into `sync_event` with `ON CONFLICT (event_id) DO NOTHING`, assigns `server_seq`, responds with per-event status (`stored`, `duplicate`, `rejected:<code>`). Client marks `stored`/`duplicate` as `sent`, keeps `rejected` for review.
2. **Pull** `GET /v1/events?after=<server_seq>&limit=N` — events from other devices in server order.
   Client: in one transaction per event, inserts into `sync_inbox` (primary key `event_id` → duplicates are no-ops), applies or flags a conflict, advances `last_pulled_seq`.
3. **Ack** `POST /v1/cursor` — client reports its last applied `server_seq` (lets the server know which devices are behind; enables future compaction).

Properties:

| Property | Mechanism |
|---|---|
| Idempotency | `event_id` unique on server and in client inbox |
| Ordering | server `server_seq` total order; per-device outbox `seq` preserved on push |
| At-least-once delivery | client retries until acknowledged; duplicates harmless |
| Resumability | cursors (`seq` on client, `server_seq` on server) |
| Retry | exponential backoff with jitter (1 s → 5 min cap); `attempts`, `next_attempt_at`, `last_error` in outbox |
| Recovery after server restore | server reports its highest `server_seq`; if lower than the client's cursor the client re-pushes all events not confirmed after that point (idempotency makes it safe) and resets its cursor |
| Recovery after workstation restore | restored device re-pulls from its restored cursor; its own events come back as duplicates of outbox entries and are ignored |
| New device | registers, then pulls from 0 (or a server snapshot in a later optimisation) |

### Invariants that later phases must keep

- **One identity per installation.** A device id must never exist on two computers. A backup restored onto a new or reinstalled computer must receive a new device id and be registered as a new device; the server rejects a device id that appears from two installations (SECURITY_REVIEW T30).
- **Version bump in the same transaction.** Repositories increment the row's `version` in the same transaction as `recordChange`, using the pre-change version as `baseVersion`.
- **Audit chains are per device**, so remote audit entries are stored as received and verified per device.
- **Clock sanity.** The server reports its time on every exchange; a device more than the HLC drift limit ahead is warned and blocked from pushing until corrected, rather than having its events silently rejected by peers (T31).
- **Outbox retention.** Acknowledged outbox rows are kept until the next verified backup, then may be compacted; the server log remains the durable record.

## 5. Applying an incoming event

```
if event_id in inbox                      → skip (duplicate)
if entity unknown locally and op=create   → insert, version = 1
if op=update and baseVersion == local.version → apply, version += 1
if op=update and baseVersion <  local.version → CONCURRENT EDIT → apply policy (§6)
if append-only entity and op != create    → reject (contract forbids it)
```

The local `version` and the event's `baseVersion` detect concurrency precisely: two devices that both edited version 3 produce two events with `baseVersion = 3`; whichever arrives second at a device finds `local.version = 4`.

## 6. Conflict policies

Defined per entity type in `ENTITY_REGISTRY` (`@dcm/shared`), so every device and the server agree. A unit test enforces that no clinical or financial entity uses automatic merge.

| Policy | Entities | Behaviour on concurrent edit |
|---|---|---|
| **append-only** | invoices (once issued), invoice lines, payments, expenses, stock movements, clinical notes, procedure records, documents, audit entries | Cannot conflict: only `create` events exist. Corrections are new records (credit note, payment reversal, note amendment). |
| **manual-review** | medical profile, tooth conditions, treatment plans and items, user accounts | Both versions are kept. The entity is flagged `has_conflict`; a `sync_conflict` row stores local and remote values. The UI shows a warning on the patient and a review screen for authorised users (Q-B10) who choose or merge; the resolution is itself a new event, audited. Until resolved, the locally visible value is the one with the higher HLC, **clearly marked as disputed**. |
| **field-merge** | patient administrative data, appointments, inventory items, suppliers | Changes to different fields merge automatically. Same field changed on both sides → flagged for review as above (no silent last-write-wins). Appointment overlaps on the same chair/time after merge are flagged. |

Deletes (tombstones) concurrent with updates are always flagged.

**Local-only entities.** Entity types in `LOCAL_ONLY_ENTITIES` (today only `user_credential`, the password hashes) are versioned and audited like the others but never produce an outbox event, and the contract rejects any event for them. The contract also rejects any payload carrying secret material (password, hash, recovery-code or key fields, and any password-hash string), whatever the entity. Synchronising accounts between workstations needs an explicitly reviewed end-to-end encrypted design first (TASKS T6.12).

## 7. Security of synchronisation

- **Transport:** HTTPS only, TLS ≥ 1.2. The server refuses to start without a certificate (plain HTTP only on loopback for development — enforced in `config.ts`). Clinic-internal CA or self-signed certificate pinned by fingerprint at device registration.
- **Device registration:** a new workstation generates a key pair; an administrator approves it on the server (or by entering a one-time code shown on the server). Each request is authenticated by the device key (signed requests or mTLS). Revoked devices are refused immediately.
- **Authorisation:** the server checks that the device is active; user-level permissions are enforced on workstations and recorded in events for audit.
- **Payload protection (defence in depth):** event payloads are encrypted end-to-end with a clinic data key shared only among registered devices, so a stolen server disk reveals only metadata (entity type, ids, timestamps). Key distribution happens during device approval.
- **Limits:** body size limits (1 MiB implemented), batch size limits, rate limits per device.
- **Audit:** server records registrations, approvals, revocations and rejected events in `server_audit`; workstations audit every applied remote event.

## 8. Status reporting

Dashboard and status bar show: configured/not configured, last successful sync, pending outbox count (implemented), open conflicts, server reachability. A persistent banner appears if a workstation has not synchronised for more than a configurable period (default 24 h).

## 9. Test plan (Phase 6)

Automated multi-device harness running several in-process workstation databases against a real server (PostgreSQL service in CI):

1. Two and three devices creating, editing, deleting offline, then syncing in every order.
2. Network interruption mid-push and mid-pull (fault-injecting transport); verify no loss/duplication.
3. Duplicate deliveries and replays of whole batches.
4. Server restart during sync; server restore from an older backup.
5. Workstation restore from backup.
6. Concurrent edits for each policy: append-only, manual-review, field-merge (same and different fields), delete vs update.
7. Clock skew (device clock hours ahead/behind; changed during operation).
8. Property-based test: random operation sequences across devices converge to identical state (except flagged conflicts, which must be identical on all devices).
9. Protocol version mismatch handling.
