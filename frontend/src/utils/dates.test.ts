import { describe, expect, it } from 'vitest';
import { lastWeeks, localDateString } from './dates';

describe('localDateString', () => {
  it('formats the local calendar day as YYYY-MM-DD', () => {
    expect(localDateString(new Date(2026, 10, 21, 9, 5))).toBe('2026-11-21');
  });

  it('pads month and day', () => {
    expect(localDateString(new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  it('uses the local day, not the UTC day (just after local midnight it is still the new day)', () => {
    // 00:30 local on the 21st is the 20th in UTC for any zone east of UTC; the date must stay the 21st.
    expect(localDateString(new Date(2026, 10, 21, 0, 30))).toBe('2026-11-21');
    expect(localDateString(new Date(2026, 10, 21, 23, 59))).toBe('2026-11-21');
  });
});

describe('lastWeeks', () => {
  it.each([
    ['a Saturday', new Date(2026, 11, 26), '2026-12-20', 0],
    ['a Sunday', new Date(2026, 11, 27), '2026-12-27', 6],
    ['a Wednesday late in the evening', new Date(2026, 11, 23, 23, 30), '2026-12-20', 3],
  ])('ends with the week of today, Sunday first (%s)', (_, today, lastSunday, future) => {
    const weeks = lastWeeks(today, 16);
    expect(weeks).toHaveLength(16);
    expect(weeks.every((w) => w.length === 7 && new Date(`${w[0]}T00:00`).getDay() === 0)).toBe(true);
    const last = weeks[15];
    expect(last[0]).toBe(lastSunday);
    expect(last[today.getDay()]).toBe(localDateString(today));
    expect(last.filter((d) => d === null)).toHaveLength(future);
  });

  it('has every day once, across a year end and clock changes', () => {
    const days = lastWeeks(new Date(2027, 3, 3), 30).flat();
    expect(new Set(days).size).toBe(210);
    expect([...days].sort()).toEqual(days);
  });
});
