import { z } from 'zod';

const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
// HEIC is left out: browsers cannot show it.
const PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const PAGE_SIZE = 100;
const REQUEST_TIMEOUT_MILLISECONDS = 15_000;
export const MAXIMUM_FOLDER_PHOTOS = 200;

export type DriveFolderPicture = { id: string; name: string };

export type DriveFolderFailure = 'not_visible' | 'api_refused' | 'unreachable';

export class DriveFolderError extends Error {
  constructor(readonly reason: DriveFolderFailure) {
    super(reason);
    this.name = 'DriveFolderError';
  }
}

const filesPageSchema = z.object({
  files: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
  nextPageToken: z.string().optional(),
});

/**
 * The pictures directly inside a folder (not sub-folders), by file name.
 * folderId must come from parseDriveFolderId. The API key travels in the query
 * string, so neither the address nor the key may ever be logged.
 */
export async function listFolderPictures(
  folderId: string,
  apiKey: string,
): Promise<{ pictures: DriveFolderPicture[]; truncated: boolean }> {
  const pictures: DriveFolderPicture[] = [];
  const typeFilter = PICTURE_TYPES.map((type) => `mimeType = '${type}'`).join(' or ');
  let pageToken: string | undefined;

  do {
    const query = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false and (${typeFilter})`,
      fields: 'nextPageToken, files(id, name)',
      orderBy: 'name',
      pageSize: String(PAGE_SIZE),
      key: apiKey,
      ...(pageToken === undefined ? {} : { pageToken }),
    });

    let response: Response;
    try {
      response = await fetch(`${DRIVE_FILES_URL}?${query.toString()}`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS),
      });
    } catch {
      throw new DriveFolderError('unreachable');
    }
    // 404: the folder does not exist or is not shared with "Anyone with the link".
    if (response.status === 404) {
      throw new DriveFolderError('not_visible');
    }
    // 400, 401, 403, 429: bad key, Drive API not enabled, or the daily limit.
    if (!response.ok) {
      throw new DriveFolderError('api_refused');
    }
    const parsed = filesPageSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      throw new DriveFolderError('api_refused');
    }
    pictures.push(...parsed.data.files);
    pageToken = parsed.data.nextPageToken;
  } while (pageToken !== undefined && pictures.length <= MAXIMUM_FOLDER_PHOTOS);

  return {
    pictures: pictures.slice(0, MAXIMUM_FOLDER_PHOTOS),
    truncated: pictures.length > MAXIMUM_FOLDER_PHOTOS,
  };
}
