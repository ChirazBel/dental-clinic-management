/**
 * Reminder list contract (T3.9): whom to call about the appointments of a day. The answer of the
 * patient is the status of the appointment; only calls that reached nobody are recorded here.
 */
import { z } from 'zod';
import type { AppointmentView } from './appointments';

export const CALL_OUTCOMES = ['no_answer', 'message_left'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];
export const CallOutcomeInput = z.enum(CALL_OUTCOMES);

/** Null: the next day the clinic works. */
export const ReminderDayInput = z.iso.date().nullable();

export interface ReminderCallView {
  outcome: CallOutcome;
  at: string;
}

export interface ReminderView {
  /** Scheduled (to call) or confirmed. */
  appointment: AppointmentView;
  phoneSecondary: string | null;
  /** The person responsible for the patient, if recorded: the one to call for a child. */
  guardian: { name: string | null; phone: string | null } | null;
  /** Calls about this time of the appointment that reached nobody, the latest first. */
  calls: ReminderCallView[];
}

export interface ReminderList {
  date: string;
  reminders: ReminderView[];
}
