import { z } from 'zod';

// The church's time zone (PRD: times are Africa/Accra).
export const CHURCH_TIME_ZONE = 'Africa/Accra';

// en-CA formats a date as 'YYYY-MM-DD'.
const accraDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: CHURCH_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today's date in Ghana, as 'YYYY-MM-DD'. */
export function todayInAccra(now: Date): string {
  return accraDateFormat.format(now);
}

/**
 * Postgres DATE columns come back from Prisma as midnight UTC, so the UTC
 * date part is the stored calendar date.
 */
export function formatCalendarDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function formatOptionalCalendarDate(date: Date | null): string | null {
  return date === null ? null : formatCalendarDate(date);
}

/** The Date Prisma expects for a DATE column holding this 'YYYY-MM-DD' date. */
export function toCalendarDate(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}

/** A real calendar date written 'YYYY-MM-DD'. */
export const calendarDateSchema = z.iso.date({ message: 'Must be a date written YYYY-MM-DD.' });

/** A time of day written 'HH:mm' (24-hour, Africa/Accra). */
export const timeOfDaySchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Must be a time written HH:mm.' });
