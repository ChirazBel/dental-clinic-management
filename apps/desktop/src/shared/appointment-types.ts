/**
 * Appointment types (T3.13): a name, the usual duration and a colour, chosen by the clinic. The
 * schema validates the form in the renderer and every call again in the main process.
 */
import { z } from 'zod';
import { DurationInput } from './appointments';
import { oneLine } from './patients';

/** Codes are stored: never rename or reuse one. */
export const TYPE_COLOURS = [
  'blue',
  'teal',
  'green',
  'yellow',
  'orange',
  'red',
  'pink',
  'violet',
] as const;
export type TypeColour = (typeof TYPE_COLOURS)[number];

export const AppointmentTypeInputSchema = z
  .object({
    name: z.string().max(4000).transform(oneLine).pipe(z.string().min(1).max(60)),
    /** Proposed when the type is chosen for an appointment; it can be changed there. */
    durationMinutes: DurationInput,
    colour: z.enum(TYPE_COLOURS),
  })
  .strict();
export type AppointmentTypeInput = z.input<typeof AppointmentTypeInputSchema>;
export type AppointmentTypeData = z.output<typeof AppointmentTypeInputSchema>;

export interface AppointmentTypeView extends AppointmentTypeData {
  id: string;
  /** Version the next change is based on. */
  version: number;
}
