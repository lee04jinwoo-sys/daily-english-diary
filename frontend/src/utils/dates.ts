/** The local calendar day as YYYY-MM-DD (not the UTC day, which differs for hours around midnight). */
export function localDateString(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The last `count` weeks as columns of days, Sunday first; the last column holds `today`. The days after today are
 * null: they have no data yet.
 */
export function lastWeeks(today: Date, count: number): (string | null)[][] {
  const firstSunday = today.getDate() - today.getDay() - 7 * (count - 1);
  return Array.from({ length: count }, (_, week) =>
    Array.from({ length: 7 }, (_, day) => {
      const offset = 7 * week + day;
      if (offset > 7 * (count - 1) + today.getDay()) return null;
      return localDateString(new Date(today.getFullYear(), today.getMonth(), firstSunday + offset));
    }),
  );
}
