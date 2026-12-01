import { z } from 'zod';

/**
 * Phone numbers default to Ghana (+233), the same rules as the frontend's
 * utils/phone.ts. Accepts '024 123 4567', '24 123 4567', '+233 24 123 4567'
 * and '233241234567', all stored as '+233241234567'. A number that already
 * has another country code ('+44...') is kept. Null when it is not a phone number.
 */
export function toInternationalPhone(input: string): string | null {
  const digits = input.replace(/[\s().-]/g, '');

  if (/^\+233\d{9}$/.test(digits)) return digits;
  if (/^233\d{9}$/.test(digits)) return `+${digits}`;
  if (/^0\d{9}$/.test(digits)) return `+233${digits.slice(1)}`;
  if (/^\d{9}$/.test(digits)) return `+233${digits}`;
  if (/^\+\d{8,15}$/.test(digits) && !digits.startsWith('+233')) return digits;

  return null;
}

const INVALID_PHONE_MESSAGE = 'Enter a valid phone number, e.g. 024 123 4567.';

/** A phone number, stored in international form. */
export const phoneSchema = z.string().transform((rawPhone, context) => {
  const phone = toInternationalPhone(rawPhone);
  if (phone === null) {
    context.addIssue({ code: 'custom', message: INVALID_PHONE_MESSAGE });
    return z.NEVER;
  }
  return phone;
});

/** An optional phone number: null, or blank text, means none. */
export const optionalPhoneSchema = z
  .string()
  .nullable()
  .transform((rawPhone, context) => {
    if (rawPhone === null || rawPhone.trim() === '') {
      return null;
    }
    const phone = toInternationalPhone(rawPhone);
    if (phone === null) {
      context.addIssue({ code: 'custom', message: INVALID_PHONE_MESSAGE });
      return z.NEVER;
    }
    return phone;
  });
