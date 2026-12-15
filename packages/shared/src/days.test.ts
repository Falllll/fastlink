import { describe, expect, it } from 'vitest';
import { addDays, dayRange, daysBetween, dayStart, utcDay } from './days.js';

describe('UTC day helpers', () => {
  it('uses the UTC day, not the local one', () => {
    expect(utcDay(new Date('2026-03-01T23:59:59.999Z'))).toBe('2026-03-01');
    expect(utcDay(new Date('2026-03-02T00:00:00.000+02:00'))).toBe('2026-03-01');
  });

  it('adds days across month and leap-year boundaries', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('counts and lists days inclusively', () => {
    expect(daysBetween('2026-01-30', '2026-02-02')).toBe(3);
    expect(dayRange('2026-01-30', '2026-02-02')).toEqual(['2026-01-30', '2026-01-31', '2026-02-01', '2026-02-02']);
    expect(dayRange('2026-01-02', '2026-01-01')).toEqual([]);
  });

  it('rejects malformed days', () => {
    expect(() => dayStart('2026-1-1')).toThrow();
  });
});
