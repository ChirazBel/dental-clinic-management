/**
 * TypeScript description of the local SQLite schema, used by Kysely for type-checked
 * queries. Must be kept in step with the migrations in ./migrations and with
 * docs/DATABASE_SCHEMA.md.
 *
 * Conventions:
 * - Primary keys of synchronised rows are UUIDv7 strings generated on the device.
 * - Timestamps are ISO-8601 UTC strings (`...Z`); display conversion to Africa/Tunis happens in the UI.
 * - Money columns are INTEGER millimes, suffixed `_millimes`.
 * - JSON columns are TEXT and validated with zod at the repository boundary.
 */
import type { ToothNotation } from '@dcm/shared';
import type { Generated, Insertable, Selectable } from 'kysely';
import type {
  DocumentCategory,
  DocumentType,
  DocumentWithdrawReason,
} from '../../shared/documents';
import type { TypeColour } from '../../shared/appointment-types';
import type { DraftForm } from '../../shared/drafts';
import type { Hygiene } from '../../shared/exams';
import type { PlanStatus } from '../../shared/plans';
import type { ProcedureCategory } from '../../shared/procedures';
import type { ToothCondition } from '../../shared/chart';
import type { AmendmentKind } from '../../shared/notes';
import type { ClosureReason, Weekday } from '../../shared/opening';
import type { CallOutcome } from '../../shared/reminders';
import type { WaitingPriority, WaitingStatus } from '../../shared/waiting';

export interface LocalDeviceTable {
  /** Always 1: this table holds exactly one row describing this installation. */
  singleton: number;
  device_id: string;
  created_at: string;
  /** Last hybrid-logical-clock value issued on this device, so the clock survives restarts. */
  last_hlc: string | null;
}

export interface AppSettingTable {
  key: string;
  /** JSON-encoded value. */
  value: string;
  updated_at: string;
}

export type OutboxStatus = 'pending' | 'sent' | 'failed';

export interface SyncOutboxTable {
  seq: Generated<number>;
  event_id: string;
  entity_type: string;
  entity_id: string;
  operation: 'create' | 'update' | 'delete';
  base_version: number;
  hlc: string;
  schema_version: number;
  user_id: string | null;
  /** JSON-encoded payload. */
  payload: string;
  created_at: string;
  status: Generated<OutboxStatus>;
  attempts: Generated<number>;
  next_attempt_at: string | null;
  last_error: string | null;
  acknowledged_at: string | null;
}

export type InboxStatus = 'applied' | 'conflict' | 'rejected';

export interface SyncInboxTable {
  event_id: string;
  source_device_id: string;
  entity_type: string;
  entity_id: string;
  hlc: string;
  received_at: string;
  status: InboxStatus;
  /** JSON-encoded original event, retained for audit and conflict review. */
  event: string;
  error_code: string | null;
}

export interface AuditLogTable {
  seq: Generated<number>;
  id: string;
  occurred_at: string;
  hlc: string;
  device_id: string;
  user_id: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  /** JSON object of non-sensitive metadata (identifiers, field names). Never patient data values. */
  details: string;
  prev_hash: string;
  hash: string;
}

/** Standard columns of every synchronised table (docs/DATABASE_SCHEMA.md §1). */
export interface SyncColumns {
  version: Generated<number>;
  created_at: string;
  created_by: string | null;
  updated_at: string;
  updated_by: string | null;
  origin_device_id: string;
  last_hlc: string;
  deleted_at: string | null;
  has_conflict: Generated<number>;
}

export interface ClinicTable {
  singleton: number;
  clinic_id: string;
  created_at: string;
  setup_completed_at: string | null;
}

export interface ClinicProfileTable extends SyncColumns {
  id: string;
  name_fr: string | null;
  name_ar: string | null;
  address_fr: string | null;
  address_ar: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  tax_id: string | null;
  cnam_convention_number: string | null;
}

/** One row, whose id is the clinic's. Each day is a JSON array of `{ from, to }`; empty: closed. */
export interface ClinicHoursTable extends SyncColumns, Record<Weekday, string> {
  id: string;
}

/** First and last day included (YYYY-MM-DD, days in the clinic). */
export interface ClinicClosureTable extends SyncColumns {
  id: string;
  starts_on: string;
  ends_on: string;
  reason: ClosureReason;
  label: string | null;
}

/** Hours that replace those of the week on these days, first and last day included. */
export interface ClinicSeasonTable extends SyncColumns, Record<Weekday, string> {
  id: string;
  name: string;
  starts_on: string;
  ends_on: string;
}

export type UserStatus = 'active' | 'disabled';

export interface UserAccountTable extends SyncColumns {
  id: string;
  username: string;
  display_name: string;
  status: UserStatus;
  must_change_password: Generated<number>;
  password_changed_at: string;
}

export interface UserCredentialTable extends SyncColumns {
  user_id: string;
  /** Argon2id PHC string. Never selected outside the credential service, never sent to the renderer. */
  password_hash: string;
}

export interface UserRoleTable extends SyncColumns {
  id: string;
  user_id: string;
  role_code: 'dentist' | 'assistant' | 'receptionist' | 'administrator';
  granted_by: string | null;
  granted_at: string;
}

export interface UserPreferenceTable extends SyncColumns {
  user_id: string;
  language: 'fr' | 'ar' | 'en';
  theme: 'light' | 'dark' | 'system';
  /** Of what is shown. Teeth are stored as FDI codes. */
  tooth_notation: ToothNotation;
}

export interface RoleOptionTable extends SyncColumns {
  id: string;
  role_code: 'dentist' | 'assistant' | 'receptionist' | 'administrator';
  permission: string;
  enabled: number;
}

export interface LoginThrottleTable {
  username_key: string;
  failed_count: number;
  last_failed_at: string | null;
  locked_until: string | null;
}

export type SessionEndReason =
  'logout' | 'expired' | 'user_disabled' | 'app_quit' | 'switch_user' | 'password_changed';

export interface AuthSessionTable {
  id: string;
  user_id: string;
  started_at: string;
  last_activity_at: string;
  locked_at: string | null;
  ended_at: string | null;
  end_reason: SessionEndReason | null;
}

export interface RecoveryKeyTable {
  key_id: string;
  /** JSON: { alg: 'argon2id', memoryCost, timeCost, parallelism, salt (base64) }. */
  kdf: string;
  /** JSON: { nonce, ciphertext, tag } (base64), AES-256-GCM of the backup master key. */
  wrapped_bmk: string;
  /** Raw backup master key, hex. Protected by the database encryption only. */
  bmk: string;
  created_at: string;
  acknowledged_at: string | null;
  retired_at: string | null;
}

export interface BackupDestinationTable {
  id: string;
  label: string;
  /** Folder chosen by an administrator through the native dialog. */
  path: string;
  created_at: string;
  created_by: string | null;
  removed_at: string | null;
}

export type BackupKind = 'scheduled' | 'manual';
export type BackupStatus = 'running' | 'verified' | 'failed' | 'pruned' | 'missing';

export interface BackupRecordTable {
  /** The backup id (also in the file header). */
  id: string;
  destination_id: string;
  file_name: string;
  kind: BackupKind;
  started_at: string;
  completed_at: string | null;
  status: BackupStatus;
  size: number | null;
  sha256: string | null;
  error_code: string | null;
  schema_version: string;
  key_id: string | null;
  /** JSON array of audit-chain heads { deviceId, hash, entries } recorded in the manifest. */
  anchors: string;
  verified_at: string | null;
  /** Documents whose file was missing or damaged here when the backup was made. */
  missing_documents: Generated<number>;
}

export interface PatientTable extends SyncColumns {
  id: string;
  file_number: string;
  last_name: string | null;
  first_name: string | null;
  last_name_ar: string | null;
  first_name_ar: string | null;
  sex: 'female' | 'male' | null;
  birth_date: string | null;
  phone_primary: string | null;
  phone_secondary: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  national_id_type: 'cin' | 'passport' | null;
  national_id: string | null;
  cnam_regime: 'public' | 'private' | 'reimbursement' | null;
  cnam_number: string | null;
  mutual_name: string | null;
  guardian_name: string | null;
  guardian_phone: string | null;
  /** Administrative notes only; clinical information belongs to the medical record. */
  notes_admin: string | null;
  /** This file is a duplicate of that one, which is kept (T3.10). */
  merged_into_id: Generated<string | null>;
}

export interface NumberSeriesTable {
  series_code: string;
  device_id: string;
  next_value: number;
  created_at: string;
}

/** Normalised text derived from `patient` (services/patient-search.ts). Local, rebuildable. */
export interface PatientSearchIndexTable {
  doc_id: Generated<number>;
  patient_id: string;
  names: string;
  numbers: string;
  sort_key: string;
  name_key: string | null;
  name_key_ar: string | null;
  phone_key: string | null;
  phone_key_2: string | null;
  national_id_key: string | null;
}

/** One row per saved version; rows are never updated (services/medical.ts). */
export interface PatientMedicalProfileTable extends SyncColumns {
  id: string;
  patient_id: string;
  /** The version this one replaces; null for the first. */
  replaces_id: string | null;
  /** JSON object: condition code to 'yes' or 'no'. A condition not asked about is absent. */
  conditions: string;
  condition_details: string | null;
  medications: string | null;
  pregnancy: 'no' | 'pregnant' | 'possible' | 'breastfeeding' | null;
  smoking: 'never' | 'former' | 'current' | null;
  other_notes: string | null;
  no_known_allergies: 0 | 1;
}

export interface AllergyTable extends SyncColumns {
  id: string;
  patient_id: string;
  substance: string;
  reaction: string | null;
  severity: 'unknown' | 'mild' | 'moderate' | 'severe' | 'anaphylaxis';
  ended_at: string | null;
  end_reason: 'entered_in_error' | 'ruled_out' | null;
}

/** Findings on the teeth. Only the end columns ever change (triggers of migration 0014). */
export interface ToothConditionTable extends SyncColumns {
  id: string;
  patient_id: string;
  tooth_fdi: number;
  /** Letters of the faces; null for the whole tooth. */
  surfaces: string | null;
  condition_code: ToothCondition;
  ended_at: string | null;
  end_reason: 'entered_in_error' | 'resolved' | 'replaced' | null;
  replaced_by_id: string | null;
}

/** A clinical note, or an amendment of one. Rows never change (triggers of migration 0015). */
export interface ClinicalNoteTable extends SyncColumns {
  id: string;
  patient_id: string;
  appointment_id: string | null;
  body: string;
  /** The note itself, never another amendment. */
  amends_note_id: string | null;
  amendment_kind: AmendmentKind | null;
}

/** What is proposed to a patient. Only a draft can change (services/plans.ts). */
export interface TreatmentPlanTable extends SyncColumns {
  id: string;
  patient_id: string;
  title: string;
  /** The id of the first of the options. */
  option_group_id: string;
  /** Grows with every save of the plan or of its items. */
  content_revision: number;
  status: PlanStatus;
  status_at: string | null;
  status_by: string | null;
  accepted_at: string | null;
  accepted_total_millimes: number | null;
}

export interface TreatmentPlanItemTable extends SyncColumns {
  id: string;
  plan_id: string;
  procedure_id: string;
  /** Copied from the procedure when the item is added. */
  name_fr: string | null;
  name_ar: string | null;
  name_en: string | null;
  phase: number;
  position: number;
  tooth_fdi: number | null;
  surfaces: string | null;
  fee_millimes: number | null;
}

/** What a user is typing. Local, never synchronised. See migration 0021. */
export interface FormDraftTable {
  id: string;
  user_id: string;
  /** The file of the target. */
  patient_id: string;
  form: DraftForm;
  target_id: string;
  /** JSON: `DraftInputSchema`. */
  content: string;
  saved_at: string;
}

/** An examination, a correction of it or its withdrawal: append-only. See migration 0019. */
export interface ClinicalExamTable extends SyncColumns {
  id: string;
  patient_id: string;
  appointment_id: string | null;
  /** Day in Tunis. */
  examined_on: string | null;
  examined_by: string | null;
  complaint: string | null;
  extraoral: string | null;
  soft_tissues: string | null;
  periodontal: string | null;
  occlusion: string | null;
  conclusion: string | null;
  hygiene: Hygiene | null;
  /** The first version, never another amendment. */
  amends_exam_id: string | null;
  amendment_kind: 'correction' | 'withdrawal' | null;
  reason: string | null;
}

/** A treatment done, or its withdrawal: append-only. See migration 0018 for the two shapes. */
export interface ProcedureRecordTable extends SyncColumns {
  id: string;
  patient_id: string;
  appointment_id: string | null;
  plan_item_id: string | null;
  procedure_id: string | null;
  name_fr: string | null;
  name_ar: string | null;
  name_en: string | null;
  tooth_fdi: number | null;
  surfaces: string | null;
  fee_millimes: number | null;
  /** Day in Tunis. */
  performed_on: string | null;
  performed_by: string | null;
  withdraws_record_id: string | null;
  reason: string | null;
}

/** Procedures of the clinic. A removed one stays, marked as deleted. */
export interface ProcedureCatalogueTable extends SyncColumns {
  id: string;
  name_fr: string | null;
  name_ar: string | null;
  name_en: string | null;
  category: ProcedureCategory;
  code: string | null;
  default_fee_millimes: number | null;
  cnam_code: string | null;
}

/** Kinds of appointments of the clinic. A removed one stays, marked as deleted. */
export interface AppointmentTypeTable extends SyncColumns {
  id: string;
  name: string;
  duration_minutes: number;
  colour: TypeColour;
}

export interface AppointmentTable extends SyncColumns {
  id: string;
  patient_id: string;
  /** The account of the dentist. No foreign key: see migration 0006. */
  practitioner_id: string;
  /** No foreign key: see migration 0010. */
  type_id: string | null;
  /** UTC instants, always `YYYY-MM-DDTHH:MM:00.000Z` so that text order is time order. */
  starts_at: string;
  ends_at: string;
  status:
    'scheduled' | 'confirmed' | 'arrived' | 'in_chair' | 'completed' | 'cancelled' | 'no_show';
  cancel_reason: 'patient' | 'clinic' | 'entered_in_error' | null;
  /** Administrative only: reception reads it. */
  notes: string | null;
}

export interface WaitingListEntryTable extends SyncColumns {
  id: string;
  patient_id: string;
  /** The account of the dentist; null: any dentist. */
  practitioner_id: string | null;
  duration_minutes: number;
  priority: WaitingPriority;
  /** JSON array of days of the week; empty: any day. */
  days: string;
  /** `HH:MM` in the clinic: the whole appointment fits between the two. */
  time_from: string | null;
  time_to: string | null;
  /** Administrative only: reception reads it. */
  notes: string | null;
  status: WaitingStatus;
  /** The appointment that was given; null unless booked. */
  appointment_id: string | null;
}

/** Append-only (triggers): a call to remind a patient that reached nobody. */
export interface ReminderCallTable extends SyncColumns {
  id: string;
  appointment_id: string;
  /** The time of the appointment when the call was made. */
  starts_at: string;
  outcome: CallOutcome;
}

/** Append-only (triggers): corrections are `document_amendment` rows (services/documents.ts). */
export interface DocumentTable extends SyncColumns {
  id: string;
  patient_id: string;
  category: DocumentCategory;
  title: string | null;
  captured_on: string | null;
  mime_type: DocumentType;
  /** Size and digest of the document itself, not of the encrypted file. */
  size: number;
  sha256: string;
}

export interface DocumentAmendmentTable extends SyncColumns {
  id: string;
  document_id: string;
  /** The amendment the user was looking at; null for the first one. */
  replaces_id: string | null;
  category: DocumentCategory;
  title: string | null;
  captured_on: string | null;
  withdrawn_reason: DocumentWithdrawReason | null;
}

/** This workstation's encrypted file of a document. Never synchronised: it holds the file's key. */
export interface DocumentFileTable {
  document_id: string;
  key_hex: string;
  stored_size: number;
  stored_sha256: string;
  stored_at: string;
}

export interface Database {
  local_device: LocalDeviceTable;
  app_setting: AppSettingTable;
  sync_outbox: SyncOutboxTable;
  sync_inbox: SyncInboxTable;
  audit_log: AuditLogTable;
  clinic: ClinicTable;
  clinic_profile: ClinicProfileTable;
  clinic_hours: ClinicHoursTable;
  clinic_closure: ClinicClosureTable;
  clinic_season: ClinicSeasonTable;
  user_account: UserAccountTable;
  user_credential: UserCredentialTable;
  user_role: UserRoleTable;
  user_preference: UserPreferenceTable;
  role_option: RoleOptionTable;
  login_throttle: LoginThrottleTable;
  auth_session: AuthSessionTable;
  recovery_key: RecoveryKeyTable;
  backup_destination: BackupDestinationTable;
  backup_record: BackupRecordTable;
  patient: PatientTable;
  number_series: NumberSeriesTable;
  patient_search_index: PatientSearchIndexTable;
  patient_medical_profile: PatientMedicalProfileTable;
  allergy: AllergyTable;
  tooth_condition: ToothConditionTable;
  clinical_note: ClinicalNoteTable;
  treatment_plan: TreatmentPlanTable;
  treatment_plan_item: TreatmentPlanItemTable;
  clinical_exam: ClinicalExamTable;
  form_draft: FormDraftTable;
  procedure_record: ProcedureRecordTable;
  procedure_catalogue: ProcedureCatalogueTable;
  appointment_type: AppointmentTypeTable;
  appointment: AppointmentTable;
  waiting_list_entry: WaitingListEntryTable;
  reminder_call: ReminderCallTable;
  document: DocumentTable;
  document_amendment: DocumentAmendmentTable;
  document_file: DocumentFileTable;
}

export type OutboxRow = Selectable<SyncOutboxTable>;
export type NewAuditRow = Insertable<AuditLogTable>;
