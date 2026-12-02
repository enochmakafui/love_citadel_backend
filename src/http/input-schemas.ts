import { z } from 'zod';
import {
  buildDriveImageUrl,
  buildDriveViewUrl,
  isDriveFolderLink,
  parseDriveFileId,
} from '../lib/google-drive-link.js';

/** Blank text from a form means "not given". */
export function optionalText(maximumLength: number) {
  return z
    .string()
    .trim()
    .max(maximumLength)
    .nullable()
    .transform((text) => (text === null || text === '' ? null : text));
}

const FOLDER_LINK_MESSAGE =
  'That is a folder link. Open the file itself, choose Share, and copy its link.';

/**
 * A Google Drive share link, saved in a fixed form built from its file id.
 * Blank or null means "no file". Anything that is not a link to a Drive file
 * is refused.
 */
function driveLinkSchema(buildAddress: (fileId: string) => string, notALinkMessage: string) {
  return z
    .string()
    .trim()
    .nullable()
    .transform((link, context) => {
      if (link === null || link === '') {
        return null;
      }
      if (isDriveFolderLink(link)) {
        context.addIssue({ code: 'custom', message: FOLDER_LINK_MESSAGE });
        return z.NEVER;
      }
      const fileId = parseDriveFileId(link);
      if (fileId === null) {
        context.addIssue({ code: 'custom', message: notALinkMessage });
        return z.NEVER;
      }
      return buildAddress(fileId);
    });
}

/** A picture kept in Google Drive: stored as an address an <img> can show. */
export const driveImageLinkSchema = driveLinkSchema(
  buildDriveImageUrl,
  'Paste the Google Drive share link of the picture.',
);

/** A receipt (photo or PDF) kept in Google Drive: stored as its viewer page. */
export const driveReceiptLinkSchema = driveLinkSchema(
  buildDriveViewUrl,
  'Paste the Google Drive share link of the receipt.',
);

export const idParamsSchema = z.object({ id: z.uuid() });
