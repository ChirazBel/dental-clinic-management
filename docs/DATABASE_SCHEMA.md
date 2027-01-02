# Database schema

Two databases exist:

1. **Workstation database** — SQLite, encrypted, one per computer (`<userData>/clinic.db`). Holds the full clinic dataset that the workstation is allowed to have, plus local sync bookkeeping.
2. **Sync server database** — PostgreSQL on the clinic server. Holds the device registry and the append-only event log (Phase 6).

## 1. Conventions (workstation)

| Convention | Rule |
|---|---|
| Primary keys | `id TEXT` UUIDv7 generated on the creating device |
| Timestamps | `TEXT` ISO-8601 UTC (`2026-12-20T09:30:00.000Z`); displayed in Africa/Tunis |
| Calendar dates | `TEXT` `YYYY-MM-DD` (birth dates, clinic days) — no time zone |
| Money | `INTEGER` millimes, column suffix `_millimes` |
| Booleans | `INTEGER` 0/1 with `CHECK` |
| Enumerations | `TEXT` with `CHECK (col IN (...))`; stable English codes, translated in the UI |
| JSON | `TEXT` with `CHECK (json_valid(col))`, validated with zod in repositories |
| Synchronised rows | carry the sync columns below |
| Deletion | soft delete (`deleted_at`) for synchronised data; physical deletion only by the retention module |
| Migrations | forward-only, bundled, named `NNNN_description`; a released migration is never edited |

Sync columns on every synchronised table:

| Column | Type | Meaning |
|---|---|---|
| `version` | INTEGER NOT NULL | Increments on every applied change; `baseVersion` of events refers to it |
| `created_at`, `created_by` | TEXT | Creation time / user id |
| `updated_at`, `updated_by` | TEXT | Last change time / user id |
| `origin_device_id` | TEXT | Device that created the row |
| `last_hlc` | TEXT | HLC of the last applied event |
| `deleted_at` | TEXT NULL | Tombstone |
| `has_conflict` | INTEGER 0/1 | Unresolved conflict flag (for manual-review entities) |

## 2. Implemented tables (migration `0001_foundation`)

`0001_foundation` is unreleased until the Phase 1 pull request is merged; it was amended once during the pre-merge review (audit index). From the first release on, it is frozen.

### `local_device`
Single row (`singleton = 1`) identifying this installation.

| Column | Type | Notes |
|---|---|---|
| singleton | INTEGER PK | `CHECK (singleton = 1)` |
| device_id | TEXT UNIQUE NOT NULL | UUIDv7, generated on first start, never changes |
| created_at | TEXT NOT NULL | |
| last_hlc | TEXT NULL | Last HLC issued; restores the clock after restart |

### `app_setting`
Device-local settings (not synchronised). Key `ui.preferences` holds the workstation language/theme until per-user preferences exist (Phase 2).

| Column | Type |
|---|---|
| key | TEXT PK |
| value | TEXT NOT NULL, JSON |
| updated_at | TEXT NOT NULL |

### `sync_outbox`
Events produced locally, in commit order (`seq`). Written only by `recordChange`.

| Column | Type | Notes |
|---|---|---|
| seq | INTEGER PK AUTOINCREMENT | Local order |
| event_id | TEXT UNIQUE | UUIDv7, idempotency key |
| entity_type, entity_id | TEXT | |
| operation | TEXT | `create` / `update` / `delete` |
| base_version | INTEGER ≥ 0 | |
| hlc | TEXT | |
| schema_version | INTEGER | Payload schema version for this entity type |
| user_id | TEXT NULL | |
| payload | TEXT JSON | |
| created_at | TEXT | |
| status | TEXT | `pending` / `sent` / `failed` |
| attempts, next_attempt_at, last_error | | Retry bookkeeping (Phase 6) |
| acknowledged_at | TEXT NULL | Server acknowledgement time |

Indexes: `(status, seq)`, `(entity_type, entity_id)`.

### `sync_inbox`
Events received from the server, keyed by `event_id` so re-delivery is a no-op.

| Column | Type | Notes |
|---|---|---|
| event_id | TEXT PK | |
| source_device_id | TEXT | |
| entity_type, entity_id, hlc | TEXT | |
| received_at | TEXT | |
| status | TEXT | `applied` / `conflict` / `rejected` |
| event | TEXT JSON | Full original event, kept for audit and conflict review |
| error_code | TEXT NULL | |

### `audit_log`
Append-only, hash-chained **per device** (`prev_hash` is the previous entry of the same `device_id`), so entries received from other computers can interleave without breaking any chain. `UPDATE`/`DELETE` are blocked by triggers; `hash = SHA-256(canonical(fields) incl. prev_hash)`; each device's first entry links to 64 zeros. Truncation of the newest entries is detected only against an anchor (latest hash) kept outside the database. Indexes: `(device_id, seq)`, `(entity_type, entity_id)`. `details` holds identifiers and field names only — never patient data values. Since PR 2c, `backup.created` details also carry `anchors_sha256`, the SHA-256 of the canonical anchors stored in that backup's `backup_record` (checked by the audit verification; never displayed). Only allow-listed detail fields are shown in the audit viewer (`shared/audit-actions.ts`).

| Column | Type |
|---|---|
| seq | INTEGER PK AUTOINCREMENT |
| id | TEXT UNIQUE (UUIDv7) |
| occurred_at, hlc, device_id | TEXT |
| user_id | TEXT NULL |
| action | TEXT (e.g. `patient.create`, `auth.login_failed`) |
| entity_type, entity_id | TEXT NULL |
| details | TEXT JSON |
| prev_hash, hash | TEXT (hash UNIQUE) |

## 2a. Implemented tables (migration `0002_security`, Phase 2 PR 2a)

⇄ = synchronised (sync columns of §1, writes through `recordChange()`); policy from `ENTITY_REGISTRY`. Local tables are never synchronised.

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `clinic` | local | `singleton`, `clinic_id`, `created_at`, `setup_completed_at` | Setup is complete only once the recovery code is acknowledged |
| `clinic_profile` | ⇄ field-merge | `id`, `name_fr`, `name_ar`, `address_fr`, `address_ar`, `city`, `phone`, `email`, `tax_id`, `cnam_convention_number` | CHECK: a French or Arabic name |
| `user_account` | ⇄ manual-review | `id`, `username` UNIQUE, `display_name`, `status` (active/disabled), `must_change_password`, `password_changed_at` | CHECK: username `[a-z0-9._-]{3,32}` |
| `user_credential` | local-only (versioned, audited, never queued) | `user_id` PK/FK, `password_hash` | CHECK: Argon2id PHC string; never returned over IPC; in `LOCAL_ONLY_ENTITIES`, so no sync event exists for it (T6.12) |
| `user_role` | ⇄ manual-review | `id`, `user_id`, `role_code` (dentist/assistant/receptionist/administrator), `granted_by`, `granted_at` | Removed roles are soft-deleted (history kept); partial UNIQUE on active (user, role) |
| `role_option` | ⇄ manual-review | `id`, `role_code`, `permission`, `enabled` | Only the allow-listed assistant options are honoured (`ROLE_OPTIONS`) |
| `user_preference` | ⇄ field-merge | `user_id` PK, `language` (fr/ar/en), `theme` (light/dark/system), `tooth_notation` (fdi/universal/palmer, migration `0020_tooth_notation`) | `tooth_notation` is only for the display: teeth are stored as FDI codes. Falls back to the workstation default |
| `login_throttle` | local | `username_key` PK, `failed_count`, `last_failed_at`, `locked_until` | Also keyed `#recovery` for recovery-code attempts |
| `auth_session` | local | `id`, `user_id`, `started_at`, `last_activity_at`, `locked_at`, `ended_at`, `end_reason` | History only; the live session is in memory |
| `recovery_key` | local | `key_id` PK, `kdf` JSON, `wrapped_bmk` JSON, `bmk`, `created_at`, `acknowledged_at`, `retired_at` | At most one confirmed (`acknowledged_at` set) and one pending row among those not retired (partial unique indexes); a pending code replaces the confirmed one only when confirmed. `bmk` is inside the encrypted database; the recovery code is never stored |

Note: password hashes never enter the sync outbox. The sync contract rejects events for local-only entities and any payload carrying secret material (SECURITY_REVIEW §5).

## 2b. Implemented tables (migration `0003_backup`, Phase 2 PR 2b)

Both tables are **local** (never synchronised, no `recordChange()`): destinations and backup history describe this computer's media. Changes are audited (`backup.*` actions, ids and codes only).

| Table | Columns | Notes |
|---|---|---|
| `backup_destination` | `id` PK, `label` (1–120), `path` (1–1024), `created_at`, `created_by`, `removed_at` | Unique on `path` among active rows; removal is a soft delete (`removed_at`), files already written stay |
| `backup_record` | `id` PK (= backup id in the file header), `destination_id` FK, `file_name`, `kind` (scheduled/manual), `started_at`, `completed_at`, `status` (running/verified/failed/pruned/missing), `size`, `sha256` (64 hex), `error_code`, `schema_version`, `key_id`, `anchors` (JSON audit heads), `verified_at` | Index (`destination_id`, `started_at`). `running` rows left by a crash become `failed`/`interrupted` at the next start; retention marks deleted files `pruned` |

`app_setting` keys added: `backup.schedule` (`{enabled, time}` in Africa/Tunis, default 13:00) and `integrity.last_full_check_at`. `login_throttle` key `#recovery` also throttles recovery-code attempts during a restore.

After a restore, the restored database keeps its history but: gets a new `local_device` id (HLC kept), has its `auth_session` rows deleted, marks `running` backup records `failed`, and records `restore.completed` as the first audit entry of the new device chain.

## 2c. Implemented tables (migration `0004_patients`, Phase 3)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `patient` | ⇄ field-merge | `id`, `file_number` UNIQUE, `last_name`, `first_name`, `last_name_ar`, `first_name_ar`, `sex` (female/male), `birth_date`, `phone_primary`, `phone_secondary`, `email`, `address`, `city`, `national_id_type` (cin/passport), `national_id`, `cnam_regime` (public/private/reimbursement), `cnam_number`, `mutual_name`, `guardian_name`, `guardian_phone`, `notes_admin` | CHECK: a complete name in one script; ID number and type together. NULL means "not recorded". Linking a guardian to another patient file is not implemented |
| `number_series` | local | `series_code` PK (`A`…`Z`), `device_id` UNIQUE, `next_value`, `created_at` | One series per device id. A restored installation has a new device id, so it takes the next free letter and cannot repeat numbers given out by the original computer after the backup |
| `patient_search_index` | local | `doc_id` PK, `patient_id` FK UNIQUE, `names`, `numbers`, `sort_key`, `name_key`, `name_key_ar`, `phone_key`, `phone_key_2`, `national_id_key` | Normalised text derived from `patient`, written in the same transaction. The `*_key` columns serve duplicate detection. `doc_id` is explicit because `VACUUM INTO` (backups) may renumber implicit rowids |
| `patient_search` | local | FTS5 over `names`, `numbers` (external content: `patient_search_index`) | Kept in step by triggers. Prefix search on 1 to 3 characters |

Search text is normalised by `@dcm/shared` (`patients/text.ts`): changing those rules requires a migration that rebuilds `patient_search_index`.

## 2d. Implemented tables (migration `0005_medical_history`, Phase 3)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `patient_medical_profile` | ⇄ manual-review | `id`, `patient_id` FK, `replaces_id` FK self, `conditions` JSON object (code → yes/no), `condition_details`, `medications`, `pregnancy` (no/pregnant/possible/breastfeeding), `smoking` (never/former/current), `other_notes`, `no_known_allergies` | One row per save; rows are never updated. The current version is the one with the latest `last_hlc`, so saving it does not touch the `patient` row that reception reads. `replaces_id` is not unique: two computers may replace the same version offline, both rows are kept, and Phase 6 flags them. A condition not asked about is absent from `conditions`; the code `blood_borne_infection` is no longer asked and only appears in earlier answers; NULL means "not recorded" |
| `allergy` | ⇄ manual-review | `id`, `patient_id` FK, `substance`, `reaction`, `severity` (unknown/mild/moderate/severe/anaphylaxis), `ended_at`, `end_reason` (entered_in_error/ruled_out) | Never deleted or reworded: ended with a reason, then recorded anew. CHECK: end date and reason together |

"No known allergies" only counts if it was saved after the last change to the patient's allergies; otherwise the status is "not recorded" and the patient must be asked again.

## 2e. Implemented tables (migration `0006_appointments`, Phase 3)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `appointment` | ⇄ field-merge | `id`, `patient_id` FK, `practitioner_id`, `starts_at`, `ends_at`, `status` (scheduled/confirmed/arrived/in_chair/completed/cancelled/no_show), `cancel_reason` (patient/clinic/entered_in_error), `notes` | CHECK: UTC instants `YYYY-MM-DDTHH:MM:00.000Z`, end after start, a reason exactly when cancelled. Never deleted. `practitioner_id` is a `user_account` id without a foreign key: how accounts travel between computers is undecided (T6.12), and an appointment must not be rejected because its dentist's account has not arrived. Overlaps are allowed by the database (deliberate overbooking, offline bookings); the service asks first. `starts_at` and `ends_at` always change together. Indexes on `starts_at` and (`patient_id`, `starts_at`) |

## 2f. Implemented tables (migration `0007_documents`, Phase 3)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `document` | ⇄ append-only | `id`, `patient_id` FK, `category`, `title`, `captured_on` (day), `mime_type` (JPEG, PNG, WebP, PDF), `size`, `sha256` | Triggers refuse UPDATE and DELETE. `size` and `sha256` are those of the document itself |
| `document_amendment` | ⇄ append-only | `id`, `document_id` FK, `replaces_id` FK self, `category`, `title`, `captured_on`, `withdrawn_reason` (wrong_patient/entered_in_error/duplicate) | Triggers refuse UPDATE and DELETE. The description shown is the latest amendment by `last_hlc`, or the document's own. A withdrawal is final, whatever another computer added at the same time. `replaces_id` is not unique (two offline corrections are both kept) |
| `document_file` | local | `document_id` PK, `key_hex`, `stored_size`, `stored_sha256`, `stored_at` | The random key of this one file, and the size and digest of the encrypted file. Never synchronised, never logged. Sending files to other computers is T6.8 |

`backup_record` gains `missing_documents`: documents whose file was missing or damaged on this computer when the backup was made.

**Files** (`main/documents/store.ts`): `<data>/documents/<document id>.dcmdoc` = `"DCMDOC\0\1"` ‖ 12-byte nonce ‖ AES-256-GCM ciphertext ‖ 16-byte tag, with `dcm-document-v1:<document id>` as associated data. At most 25 MiB of content. A file is written under a `.partial` name and flushed, then renamed inside the transaction that records the document: a recorded document always has its complete file. Files are never changed. A crash can at worst leave an encrypted file that no record (and no key) refers to.

## 2g. Implemented tables (migration `0008_opening`, Phase 3)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `clinic_hours` | ⇄ field-merge | `id`, `mon` … `sun` (JSON arrays of `{ from, to }`, `HH:MM`, clinic time) | One row, whose `id` is the clinic id: two computers entering the hours offline change the same record. An empty array: closed that day. No row: hours not known, nothing is considered closed. At most two periods a day, in order (checked by zod) |
| `clinic_closure` | ⇄ field-merge | `id`, `starts_on`, `ends_on` (days, both included), `reason` (12 public holidays, leave, training, other), `label` | CHECK: order of the days, known reasons. Removing one sets `deleted_at` (a `delete` event). Closures may overlap. Index on `ends_on` |

Closing a day changes no appointment.

## 2h. Implemented tables (migration `0009_waiting_list`, Phase 3)

| Table | Sync | Columns | Rules |
|---|---|---|---|
| `waiting_list_entry` | ⇄ field-merge | `id`, `patient_id` → `patient`, `practitioner_id` (null: any dentist; no foreign key, as in §2e), `duration_minutes`, `priority` (normal, urgent), `days` (JSON array of `mon` … `sun`; empty: any day), `time_from`, `time_to` (`HH:MM`, clinic time; null: no limit), `notes` (administrative), `status` (waiting, booked, removed), `appointment_id` → `appointment` | CHECK: `appointment_id` is set exactly when the status is `booked`. Nothing is deleted. The two times and the duration are always written together, so that a merge cannot mix two windows. Index on `status` |

Two computers working offline may add the same patient twice, or book the same request twice: the database does not refuse it. The appointments of both remain, visible in the calendar.

## 2i. Implemented tables (migration `0010_appointment_types`, Phase 3)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `appointment_type` | ⇄ field-merge | `id`, `name`, `duration_minutes`, `colour` (blue, teal, green, yellow, orange, red, pink, violet) | CHECK: name of 1 to 60 characters, 5 to 480 minutes, known colours. Removing one sets `deleted_at` (a `delete` event) |

`appointment` gains `type_id` (null: no type), without a foreign key: an appointment received before its type is kept. The duration is copied when the appointment is booked, never read from the type afterwards. Two computers working offline may add the same name twice: the database does not refuse it, and one of the two can be removed.

## 2j. Implemented tables (migration `0011_seasons`, Phase 3)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `clinic_season` | ⇄ field-merge | `id`, `name` (1 to 60 characters), `starts_on`, `ends_on` (days, both included), `mon` … `sun` (as in `clinic_hours`) | Hours that replace those of the week on these days; a closure still wins. The service refuses two periods on the same day. The database does not, because two computers can each add one offline: both are kept, and the one that starts later counts on the shared days. Removing one sets `deleted_at`. Index on `ends_on` |

## 2k. Implemented tables (migration `0012_reminder_calls`, Phase 3)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `reminder_call` | ⇄ append-only | `id`, `appointment_id` → `appointment`, `starts_at` (the time of the appointment when the call was made), `outcome` (no_answer, message_left) | A call that reached nobody. The answer of the patient is the status of the appointment. Calls about an earlier time of the appointment are kept but no longer shown. Triggers refuse updates and deletes. Index on `appointment_id` |

## 2l. Implemented columns (migration `0013_patient_merge`, Phase 3)

`patient` gains `merged_into_id` → `patient` (null: a file in use; CHECK: never itself; partial index). A file with a value is a duplicate of that one.

- No record moves: `patient_id` in every other table stays the file the record was made in. Reads go through `services/patient-files.ts`, which gives the files of a patient, or the file to show for a record. **A new table with a `patient_id` must be read the same way.**
- One level only: a file that has merged files cannot be merged into another.
- A merged file is not in `patient_search_index`; the names and numbers of the kept file's row include those of its merged files. It is refused by every read and write of its own, and its file number stays taken.
- A merged file cannot be edited, so its `last_hlc` is the moment of the merge. Its medical answers, and those of the kept file, need a review as long as the kept file has no version later than that.

## 2m. Implemented tables (migration `0014_tooth_condition`, Phase 4)

### `tooth_condition` ⇄ (manual-review)

`id, patient_id, tooth_fdi, surfaces, condition_code, ended_at, end_reason, replaced_by_id` and the sync columns (§1).

- `tooth_fdi`: 11 to 48 or 51 to 85, checked by the database. `surfaces`: letters of the faces in the order `MOIDBL`, null for the whole tooth. `condition_code`: stable codes of `apps/desktop/src/shared/chart.ts`.
- What was found never changes and no row is deleted (triggers). A finding is ended once: `entered_in_error`, `resolved`, or `replaced` with the finding that took its place in `replaced_by_id`.
- The chart of a past day is the findings recorded by the end of that day in Tunis and not ended by then. Mistakes withdrawn later are part of it: it shows what the clinic knew.
- Findings that exclude each other (a crown on a missing tooth) are refused by the service on one computer, not by the database: two computers working offline may record both, and both must be kept for review (Phase 6).

## 2n. Implemented tables (migration `0015_clinical_note`, Phase 4)

### `clinical_note` ⇄ (append-only)

`id, patient_id, appointment_id, body, amends_note_id, amendment_kind` and the sync columns (§1).

- A row is a note, or an amendment of one: `addition`, `correction` or `withdrawal`. Both amendment columns are set together (CHECK). An amendment points at the note itself, never at another amendment, so amendments written on two offline computers are both kept.
- No row is changed or deleted (triggers). The author is `created_by` and the date `created_at`: this is attribution to the logged-in user, not an electronic signature in the legal sense (Q-L7).
- An amendment has the `patient_id` of its note, also when it is written from the file that note was merged into, so separating two files keeps them together.
- `appointment_id`: a visit of the same patient that was not cancelled or missed when the note was written (checked by the service). `body`: 1 to 5000 characters.
- A withdrawal is final: the service refuses any further amendment. The text stays readable.

## 2o. Implemented tables (migration `0016_procedure_catalogue`, Phase 4)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `procedure_catalogue` | ⇄ field-merge | `id`, `name_fr`, `name_ar`, `name_en`, `category`, `code`, `default_fee_millimes`, `cnam_code` | CHECK: a French or an Arabic name, known categories, a whole number of millimes from 0 to 100 000 dinars. Removing one sets `deleted_at` (a `delete` event) |

- `default_fee_millimes` null: no usual fee; 0: free. It is a default only: plans and treatments done copy the fee, so that changing it never changes a past amount.
- `cnam_code` is kept as the clinic typed it, without a check against the nomenclature (Q-B6).
- The service refuses a name or code already used. Two computers working offline may still add the same one: the database keeps both, and one can be removed.

## 2p. Implemented tables (migration `0017_treatment_plan`, Phase 4)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `treatment_plan` | ⇄ manual-review | `id`, `patient_id`, `title`, `option_group_id`, `content_revision`, `status`, `status_at`, `status_by`, `accepted_at`, `accepted_total_millimes` | CHECK: known statuses (`draft`, `accepted`, `declined`, `completed`, `stopped`), and an acceptance exactly for `accepted`, `completed` and `stopped`. Triggers: the acceptance is written once, the patient and the group never change, no row is deleted |
| `treatment_plan_item` | ⇄ manual-review | `id`, `plan_id`, `procedure_id`, `name_fr`, `name_ar`, `name_en`, `phase`, `position`, `tooth_fdi`, `surfaces`, `fee_millimes` | CHECK: phase 1 to 9, FDI teeth, faces only with a tooth, whole millimes from 0 to 100 000 dinars. Triggers: the plan, the procedure and its names never change, no row is deleted. Removing an item sets `deleted_at` |

- `option_group_id`: the id of the first plan of the group. Plans of one group are options for the same need. The service accepts one at a time and declines the drafts of the group with it.
- `fee_millimes` null: not decided yet. Such a plan cannot be accepted. The names and the fee are copies: changing or removing the procedure never changes a plan.
- `content_revision` grows with every save, so that each save is also a change of the plan row. Two computers that change the items of one plan offline, or accept it while the other changes it, then conflict on that row and go to manual review (Phase 6).
- `plan_id` and `procedure_id` have no foreign key: an item may be received before them. Only the service refuses to change the items of an accepted plan, for the same reason.

## 2q. Implemented tables (migration `0018_procedure_record`, Phase 4)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `procedure_record` | ⇄ append-only | `id`, `patient_id`, `appointment_id`, `plan_item_id`, `procedure_id`, `name_fr`, `name_ar`, `name_en`, `tooth_fdi`, `surfaces`, `fee_millimes`, `performed_on`, `performed_by`, `withdraws_record_id`, `reason` | A row is a treatment or the withdrawal of one, never both (CHECK). Same checks on teeth, faces and fees as `treatment_plan_item`. Triggers: no update, no delete |

- `performed_on` is a calendar day in Tunis, not an instant. `appointment_id` is the visit of the patient on that day, found by the service: with the same dentist first.
- `plan_item_id` and `procedure_id` have no foreign key: a treatment may be received before them. An item counts as done while it has a treatment that is not withdrawn. The service refuses a second one; two computers working offline may both add one, and one is then withdrawn.
- A treatment for a plan item is stored in the file of the plan, so that separating merged files keeps them together.

## 2r. Implemented tables (migration `0019_clinical_exam`, Phase 4)

| Table | Sync | Columns (besides sync columns) | Notes |
|---|---|---|---|
| `clinical_exam` | ⇄ append-only | `id`, `patient_id`, `appointment_id`, `examined_on`, `examined_by`, `complaint`, `extraoral`, `soft_tissues`, `periodontal`, `occlusion`, `conclusion`, `hygiene`, `amends_exam_id`, `amendment_kind`, `reason` | A row is an examination, a `correction` with its complete text, or a `withdrawal` with only a reason (CHECK). At least one section is filled. Triggers: no update, no delete |

- `amends_exam_id` is always the first version. The latest correction is shown and the earlier versions stay readable, so corrections made on two offline computers are both kept.
- `examined_on` is a calendar day in Tunis. `appointment_id` is the visit of the patient on that day, found by the service as for `procedure_record`.
- The sections are columns rather than JSON, so that the database can check them. They are provisional (Q-B22): another section is a new nullable column.

## 2s. Implemented tables (migration `0021_form_draft`, Phase 4)

| Table | Sync | Columns | Notes |
|---|---|---|---|
| `form_draft` | local | `id`, `user_id`, `patient_id`, `form` (`note`, `amendment`, `exam`, `correction`), `target_id`, `content` JSON, `saved_at` | What a user is typing. UNIQUE (`user_id`, `form`, `target_id`). Replaced while typing, deleted when the record is saved or the form is cancelled |

- `target_id`: the patient for a new record, otherwise the note or examination being amended. `patient_id` is the file it belongs to, read through `patient-files.ts` like every table with a patient.
- Not a record: no sync columns, no audit. Only `services/drafts.ts` reads it, always for one user.

## 3. Planned schema (by phase)

Columns listed are the essential ones; the sync columns of §1 are implied for synchronised tables (marked ⇄). Policy = conflict policy from `ENTITY_REGISTRY` in `@dcm/shared`.

### Phase 2 — security and administration
Implemented in migrations `0002_security` (§2a) and `0003_backup` (§2b).

### Phase 3 — patients and appointments
Patient register: implemented in migration `0004_patients` (§2c). Medical history and allergies: migration `0005_medical_history` (§2d). Appointments: migration `0006_appointments` (§2e). Documents: migration `0007_documents` (§2f). Opening hours and closed days: migration `0008_opening` (§2g). Waiting list: migration `0009_waiting_list` (§2h). Appointment types: migration `0010_appointment_types` (§2i). Hours of a period: migration `0011_seasons` (§2j). Merged files: migration `0013_patient_merge` (§2l). Reminder calls: migration `0012_reminder_calls` (§2k).
- There is no `chair` table: the clinic has one chair (Q-B15). There is no `practitioner` table: dentists are accounts with the dentist role.

### Phase 4 — dental records
- `tooth_condition`: implemented, see §2m.
- `procedure_catalogue`: implemented, see §2o. There is no `condition_catalogue`: the findings are a fixed list (Q-B21).
- `clinical_exam`: implemented, see §2r.
- `clinical_note`: implemented, see §2n.
- `treatment_plan` and `treatment_plan_item`: implemented, see §2p. A signed quote will be a document (Q-L11).
- `procedure_record`: implemented, see §2q.

### Phase 5 — finance
- `invoice` ⇄ (append-only once issued): `id, number UNIQUE (series + sequence), patient_id, issued_at, status (draft/issued/cancelled_by_credit_note), subtotal_millimes, vat_millimes, stamp_millimes, total_millimes, currency='TND', credit_note_for NULL, issued_by`. Drafts are device-local until issued.
- `invoice_line` ⇄ (append-only): `id, invoice_id, procedure_record_id NULL, description, quantity, unit_price_millimes, vat_rate_bp, line_total_millimes`.
- `payment` ⇄ (append-only): `id, patient_id, received_at, amount_millimes (≠0), method (cash/cheque/card/transfer/insurance), reference, received_by, reverses_payment_id NULL, reason`. A correction is a negative payment referencing the original.
- `payment_allocation` ⇄ (append-only): `payment_id, invoice_id, amount_millimes`.
- `expense` ⇄ (append-only, reversals as above), `expense_category` ⇄.
- `cash_closing` ⇄ (append-only): `id, day, device_id, closed_by, expected_millimes, counted_millimes, difference_millimes`.
- Balances are computed (views), never stored as mutable totals.

### Phase 7 — inventory and administration
- `inventory_item` ⇄ (field-merge): `id, name, category, unit, min_quantity, active`.
- `stock_lot` ⇄: `id, item_id, lot_number, expires_on`.
- `stock_movement` ⇄ (append-only): `id, item_id, lot_id, quantity (signed), kind (receipt/consumption/adjustment/loss/return), supplier_id, unit_cost_millimes, occurred_at, by_user`. Quantity on hand = Σ movements.
- `supplier` ⇄ (field-merge).
- `retention_policy`, `deletion_request` (pending Q-L2).

### Phase 6 — synchronisation additions (workstation)
- `sync_conflict`: `id, entity_type, entity_id, local_event_id, remote_event_id, fields JSON, detected_at, status (open/resolved), resolution (kept_local/kept_remote/merged), resolved_by, resolved_at, resolution_event_id`.
- `sync_state`: `key PK, value` — server URL, last pulled server sequence, device credential reference.

## 4. Sync server schema (PostgreSQL, Phase 6)

```sql
create table device (
  id uuid primary key,
  name text not null,
  public_key text not null,             -- device authentication key
  status text not null check (status in ('pending','active','revoked')),
  registered_at timestamptz not null,
  approved_by uuid,
  revoked_at timestamptz
);

create table sync_event (
  server_seq bigserial primary key,     -- total order assigned by the server
  event_id uuid not null unique,        -- idempotency
  device_id uuid not null references device(id),
  user_id uuid,
  entity_type text not null,
  entity_id uuid not null,
  operation text not null,
  base_version integer not null,
  hlc text not null,
  schema_version integer not null,
  payload jsonb not null,               -- encrypted envelope, see SYNCHRONIZATION.md §7
  received_at timestamptz not null default now()
);
create index on sync_event (entity_type, entity_id);

create table device_cursor (
  device_id uuid primary key references device(id),
  last_acked_seq bigint not null default 0,
  last_seen_at timestamptz
);

create table server_audit (
  id bigserial primary key,
  occurred_at timestamptz not null default now(),
  device_id uuid,
  action text not null,
  details jsonb not null
);
```

The server never updates or deletes `sync_event` rows; compaction (snapshots) is a later optimisation.

## 5. Backup format v1 (Phase 2, implemented)

File `dcm-backup-YYYYMMDDTHHMMSSZ-<8 hex>.dcmbackup` (`backup/format.ts`):

```
magic "DCMBKP\0\1" (8 bytes) | header length u32 BE | header (canonical JSON, ≤ 64 KiB)
| encrypted stream: chunks of ≤ 1 MiB, each AES-256-GCM ciphertext ‖ 16-byte tag
```

- **Header** (strict schema): format version, backup id, clinic id, source device id, created_at, app and schema versions, `key_id` of the recovery key, Argon2id parameters and salt, the BMK wrapped by the recovery-code KEK, the 8-byte nonce prefix, the chunk size, and the per-backup DEK wrapped by the BMK. `H` = SHA-256 of the canonical JSON of every header field except the wrapped DEK; the DEK wrap is bound to it (AAD `dcm-dek-v1:` ‖ H), so changing any header field makes the DEK unrecoverable.
- **Stream**: chunk `i` uses nonce = prefix ‖ u32 `i` and AAD = H ‖ u64 `i` ‖ last-chunk flag, so reordering, truncation, appending and header substitution are detected.
- **Plaintext of the stream**: framed parts; the first is `manifest.json` (≤ 32 MiB: backup and clinic ids, created_at, schema version, snapshot key SK, size and SHA-256 of each part, table row counts, per-device audit heads and chain validity), then `database.sqlite`, the SQLCipher snapshot encrypted under SK.
- **Keys**: recovery code → Argon2id → KEK → BMK (also stored raw inside the encrypted database, `recovery_key.bmk`) → DEK. The database key of the source computer is never in a backup.
- **Restore** refuses unknown formats, newer schemas, tampered content, a wrong code and anchor mismatches before touching the live database; then re-keys the snapshot to a new key, migrates it, and swaps it in through the restore journal (`backup/restore-journal.ts`).
- **Documents** follow the database as parts `documents/<document id>.dcmdoc`, copied as they are on disk (still encrypted with their own keys, which are in the database). Reading a backup back, and restoring it, require every one to match the size and SHA-256 in the database's `document_file`. A document missing or damaged on the computer does not stop the backup: it is left out and counted in `missing_documents`.
- **Lost documents** (T3.16): `stored_size` and `stored_sha256` in `document_file` are enough to recognise the exact encrypted file in `dcm-documents` or in a backup's parts, so a missing or damaged one is brought back without restoring the database. The key never comes from the backup.
- **Format 2** (T3.15, automatic backups of a clinic that has documents): the same container, whose header and manifest say `format: 2`. It has no document parts; the manifest lists the documents in `documents` (`id`, `size`, `sha256`), and their encrypted files are in `dcm-documents/<first 2 hex digits>/<sha256>.dcmdoc` next to the backup, once for all backups of the folder (`backup/separate-documents.ts`). A file is used only if its size and SHA-256 are the ones in the authenticated manifest. These files are never deleted by the application. Versions before T3.15 refuse format 2 (`unsupported_format`). Manual backups stay in format 1. `backup_record.status` `missing` with `error_code` `documents_missing` means that the backup file is good and a document next to it is not.
