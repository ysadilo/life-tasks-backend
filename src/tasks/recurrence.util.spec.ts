import { Recurrence, RecurrenceUnit } from '@prisma/client';
import { normalizeRecurrenceDays, occursOn, recurrenceDaysError } from './recurrence.util';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
// 2026-12-07 is a Monday.
const series = {
  dueDate: day('2026-12-07'),
  recurrenceEndDate: null,
  recurrenceDays: [1, 4],
};

describe('weekly series on several weekdays', () => {
  it('falls on each picked weekday from the start on', () => {
    const task = { ...series, recurrence: Recurrence.weekly };
    expect(occursOn(task, day('2026-12-07'))).toBe(true); // Mon
    expect(occursOn(task, day('2026-12-08'))).toBe(false); // Tue
    expect(occursOn(task, day('2026-12-10'))).toBe(true); // Thu
    expect(occursOn(task, day('2026-12-14'))).toBe(true); // next Mon
    expect(occursOn(task, day('2026-12-03'))).toBe(false); // Thu before the start
  });

  it('keeps the start weekday when no days are stored', () => {
    const task = { ...series, recurrence: Recurrence.weekly, recurrenceDays: [] };
    expect(occursOn(task, day('2026-12-14'))).toBe(true);
    expect(occursOn(task, day('2026-12-10'))).toBe(false);
  });

  it('skips the weeks in between for every N weeks', () => {
    const task = {
      ...series,
      recurrence: Recurrence.custom,
      recurrenceInterval: 2,
      recurrenceUnit: RecurrenceUnit.week,
    };
    expect(occursOn(task, day('2026-12-10'))).toBe(true); // Thu, week 0
    expect(occursOn(task, day('2026-12-14'))).toBe(false); // Mon, week 1
    expect(occursOn(task, day('2026-12-24'))).toBe(true); // Thu, week 2
  });
});

describe('normalizeRecurrenceDays', () => {
  it('keeps sorted unique days for weekly cadences only', () => {
    expect(normalizeRecurrenceDays(Recurrence.weekly, null, [4, 1, 4])).toEqual([1, 4]);
    expect(normalizeRecurrenceDays(Recurrence.custom, RecurrenceUnit.week, [0])).toEqual([0]);
    expect(normalizeRecurrenceDays(Recurrence.custom, RecurrenceUnit.month, [0])).toEqual([]);
    expect(normalizeRecurrenceDays(Recurrence.daily, null, [1])).toEqual([]);
  });

  it('rejects anything but weekday numbers', () => {
    expect(recurrenceDaysError([0, 6])).toBeNull();
    expect(recurrenceDaysError([7])).not.toBeNull();
    expect(recurrenceDaysError(['1'])).not.toBeNull();
  });
});
