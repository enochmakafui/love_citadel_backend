import { z } from 'zod';
import { isStoredFileUrl } from '../lib/file-storage.js';

/** Blank text from a form means "not given". */
export function optionalText(maximumLength: number) {
  return z
    .string()
    .trim()
    .max(maximumLength)
    .nullable()
    .transform((text) => (text === null || text === '' ? null : text));
}

/**
 * A picture or receipt reference: only one this API's upload route handed
 * out, so a record can never point a visitor's browser at another site.
 */
export const storedFileUrlSchema = z
  .string()
  .nullable()
  .refine((url) => url === null || isStoredFileUrl(url), {
    message: 'Upload the file again.',
  });

export const idParamsSchema = z.object({ id: z.uuid() });
