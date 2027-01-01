import type { Migration, MigrationProvider } from 'kysely/migration';
import { migration0001Foundation } from './0001_foundation';
import { migration0002Security } from './0002_security';
import { migration0003Backup } from './0003_backup';
import { migration0004Patients } from './0004_patients';
import { migration0005MedicalHistory } from './0005_medical_history';
import { migration0006Appointments } from './0006_appointments';
import { migration0007Documents } from './0007_documents';
import { migration0008Opening } from './0008_opening';
import { migration0009WaitingList } from './0009_waiting_list';
import { migration0010AppointmentTypes } from './0010_appointment_types';
import { migration0011Seasons } from './0011_seasons';
import { migration0012ReminderCalls } from './0012_reminder_calls';
import { migration0013PatientMerge } from './0013_patient_merge';
import { migration0014ToothCondition } from './0014_tooth_condition';
import { migration0015ClinicalNote } from './0015_clinical_note';
import { migration0016ProcedureCatalogue } from './0016_procedure_catalogue';
import { migration0017TreatmentPlan } from './0017_treatment_plan';
import { migration0018ProcedureRecord } from './0018_procedure_record';
import { migration0019ClinicalExam } from './0019_clinical_exam';
import { migration0020ToothNotation } from './0020_tooth_notation';
import { migration0021FormDraft } from './0021_form_draft';

/**
 * Ordered list of migrations. Names sort lexicographically in application order.
 * Migrations are bundled into the application (no filesystem discovery) so a packaged
 * build always carries exactly the migrations it was tested with.
 */
export const MIGRATIONS: Record<string, Migration> = {
  '0001_foundation': migration0001Foundation,
  '0002_security': migration0002Security,
  '0003_backup': migration0003Backup,
  '0004_patients': migration0004Patients,
  '0005_medical_history': migration0005MedicalHistory,
  '0006_appointments': migration0006Appointments,
  '0007_documents': migration0007Documents,
  '0008_opening': migration0008Opening,
  '0009_waiting_list': migration0009WaitingList,
  '0010_appointment_types': migration0010AppointmentTypes,
  '0011_seasons': migration0011Seasons,
  '0012_reminder_calls': migration0012ReminderCalls,
  '0013_patient_merge': migration0013PatientMerge,
  '0014_tooth_condition': migration0014ToothCondition,
  '0015_clinical_note': migration0015ClinicalNote,
  '0016_procedure_catalogue': migration0016ProcedureCatalogue,
  '0017_treatment_plan': migration0017TreatmentPlan,
  '0018_procedure_record': migration0018ProcedureRecord,
  '0019_clinical_exam': migration0019ClinicalExam,
  '0020_tooth_notation': migration0020ToothNotation,
  '0021_form_draft': migration0021FormDraft,
};

export const LATEST_SCHEMA_VERSION = Object.keys(MIGRATIONS).sort().at(-1)!;

export const bundledMigrationProvider: MigrationProvider = {
  getMigrations: () => Promise.resolve(MIGRATIONS),
};
