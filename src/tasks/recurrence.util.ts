import { Recurrence, RecurrenceUnit } from '@prisma/client';

// Mirrors the occurrence rule in the FE (src/lib/recurrence.ts). No shared
// package exists between the two repos yet (see CLAUDE.md §2) — this is a
// deliberate, minimal duplication of one small pure function rather than
// standing up package infra for it.

const DAY = 86_400_000;

/** Upper bound on a custom interval, so the missed-occurrence lookback stays bounded. */
export const MAX_CUSTOM_INTERVAL = 365;
const UNIT_DAYS: Record<RecurrenceUnit, number> = { day: 1, week: 7, month: 31 };

function startOfUTCDay(date: Date): Date {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** Whole Monday-to-Sunday weeks from `start`'s week to `day`'s. */
function weeksBetween(start: Date, day: Date): number {
  const monday = (d: Date) => d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY;
  return Math.round((monday(day) - monday(start)) / (7 * DAY));
}

function monthsBetween(start: Date, day: Date): number {
  return (day.getUTCFullYear() - start.getUTCFullYear()) * 12 + day.getUTCMonth() - start.getUTCMonth();
}

function matchesCustom(day: Date, start: Date, interval: number, unit: RecurrenceUnit, days: number[]): boolean {
  switch (unit) {
    case RecurrenceUnit.day:
      return Math.round((day.getTime() - start.getTime()) / DAY) % interval === 0;
    case RecurrenceUnit.week:
      if (days.length) return days.includes(day.getUTCDay()) && weeksBetween(start, day) % interval === 0;
      return Math.round((day.getTime() - start.getTime()) / DAY) % (7 * interval) === 0;
    case RecurrenceUnit.month:
      // ponytail: like `monthly`, a series anchored on the 29th–31st skips shorter months.
      return day.getUTCDate() === start.getUTCDate() && monthsBetween(start, day) % interval === 0;
  }
}

/** Why a custom cadence is invalid, or null. Non-custom cadences carry no interval/unit. */
export function customRecurrenceError(
  recurrence: Recurrence | null | undefined,
  interval: number | null | undefined,
  unit: RecurrenceUnit | null | undefined
): string | null {
  if (recurrence !== Recurrence.custom) return null;
  if (!Number.isInteger(interval) || interval! < 1 || interval! > MAX_CUSTOM_INTERVAL || !unit) {
    return `A custom recurrence needs a whole-number interval from 1 to ${MAX_CUSTOM_INTERVAL} and a unit (day, week or month).`;
  }
  return null;
}

/** Only weekly series and custom weeks keep weekdays: sorted, unique, each 0–6. Anything else keeps none. */
export function normalizeRecurrenceDays(
  recurrence: Recurrence | null | undefined,
  unit: RecurrenceUnit | null | undefined,
  days: number[] | null | undefined
): number[] {
  const weekly = recurrence === Recurrence.weekly || (recurrence === Recurrence.custom && unit === RecurrenceUnit.week);
  return weekly ? [...new Set(days ?? [])].sort((a, b) => a - b) : [];
}

/** Why a list of weekdays is invalid, or null. */
export function recurrenceDaysError(days: unknown): string | null {
  if (days == null) return null;
  const valid = Array.isArray(days) && days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return valid ? null : 'recurrenceDays must be weekday numbers from 0 (Sunday) to 6 (Saturday).';
}

function matchesRule(day: Date, start: Date, task: RecurringTaskLike): boolean {
  const r = task.recurrence!;
  const diffDays = Math.round((day.getTime() - start.getTime()) / DAY);
  switch (r) {
    case Recurrence.daily:
      return true;
    case Recurrence.weekdays:
      return day.getUTCDay() >= 1 && day.getUTCDay() <= 5;
    case Recurrence.weekly:
      return task.recurrenceDays?.length ? task.recurrenceDays.includes(day.getUTCDay()) : diffDays % 7 === 0;
    case Recurrence.biweekly:
      return diffDays % 14 === 0;
    case Recurrence.monthly:
      return day.getUTCDate() === start.getUTCDate();
    case Recurrence.custom:
      return matchesCustom(
        day,
        start,
        task.recurrenceInterval ?? 1,
        task.recurrenceUnit ?? RecurrenceUnit.day,
        task.recurrenceDays ?? []
      );
  }
}

interface RecurringTaskLike {
  recurrence: Recurrence | null;
  recurrenceInterval?: number | null;
  recurrenceUnit?: RecurrenceUnit | null;
  recurrenceDays?: number[];
  dueDate: Date | null;
  recurrenceEndDate: Date | null;
  extraTodayDates?: Date[];
  completedDates?: Date[];
  skippedDates?: Date[];
}

/** Was that day dropped from the series with "Skip today"? */
export function isSkippedOn(task: RecurringTaskLike, day: Date): boolean {
  const target = startOfUTCDay(day).getTime();
  return (task.skippedDates ?? []).some((d) => startOfUTCDay(d).getTime() === target);
}

/** `day` is a UTC-midnight date. */
export function occursOn(task: RecurringTaskLike, day: Date): boolean {
  if (!task.recurrence || !task.dueDate) return false;
  const start = startOfUTCDay(task.dueDate);
  const d = startOfUTCDay(day);
  if (d < start) return false;
  if (task.recurrenceEndDate && d > startOfUTCDay(task.recurrenceEndDate)) return false;
  if (isSkippedOn(task, d)) return false;
  return matchesRule(d, start, task);
}

/** Does the series show up on `day`: by its cadence, or forced onto that day by a Triage "add to today". */
export function hasOccurrenceOn(task: RecurringTaskLike, day: Date): boolean {
  if (occursOn(task, day)) return true;
  const target = startOfUTCDay(day).getTime();
  return (task.extraTodayDates ?? []).some((d) => startOfUTCDay(d).getTime() === target);
}

/** Has that day's occurrence been ticked off? */
export function isOccurrenceDone(task: RecurringTaskLike, day: Date): boolean {
  const target = startOfUTCDay(day).getTime();
  return (task.completedDates ?? []).some((d) => startOfUTCDay(d).getTime() === target);
}

/** Longest gap between occurrences of this series, plus slack — bounds the backward scan. */
function lookbackDays(task: RecurringTaskLike): number {
  if (task.recurrence !== Recurrence.custom) return 35;
  return (task.recurrenceInterval ?? 1) * UNIT_DAYS[task.recurrenceUnit ?? RecurrenceUnit.day] + 4;
}

/** Most recent occurrence day strictly before `today`, or null if none within the lookback window. */
export function previousOccurrenceBefore(task: RecurringTaskLike, today: Date): Date | null {
  if (!task.recurrence || !task.dueDate) return null;
  const start = startOfUTCDay(task.dueDate);
  const todayDay = startOfUTCDay(today);
  const earliest = new Date(Math.max(start.getTime(), todayDay.getTime() - lookbackDays(task) * DAY));
  for (let d = new Date(todayDay.getTime() - DAY); d >= earliest; d = new Date(d.getTime() - DAY)) {
    if (occursOn(task, d)) return d;
  }
  return null;
}
