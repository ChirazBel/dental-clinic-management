const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Completed years between two calendar dates (YYYY-MM-DD); null if either is malformed or reversed. */
export function ageInYears(birthDate: string, on: string): number | null {
  const b = DATE.exec(birthDate);
  const d = DATE.exec(on);
  if (!b || !d || birthDate > on) return null;
  const years = Number(d[1]) - Number(b[1]);
  // Someone born on 29 February completes a year on 1 March of a common year.
  return `${d[2]}-${d[3]}` >= `${b[2]}-${b[3]}` ? years : years - 1;
}
