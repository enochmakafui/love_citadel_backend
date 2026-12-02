// Lists the pictures in a Drive folder that is shared as "Anyone with the
// link", without any Google credentials: it reads the folder's public page
// (the one Google offers for embedding a folder). That page is not a
// documented API, so if Google changes it the import answers "did not answer"
// instead of guessing, and single links keep working.
const FOLDER_PAGE_URL = 'https://drive.google.com/embeddedfolderview';
const FOLDER_PAGE_MARKER = 'flip-entries';
const ENTRY_SEPARATOR = '<div class="flip-entry" id="entry-';
const FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;
const MIME_TYPE_PATTERN = /\/type\/([a-z]+\/[a-z0-9.+-]+)"/;
const TITLE_PATTERN = /class="flip-entry-title">([^<]*)</;
// HEIC is left out: browsers cannot show it.
const PICTURE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const REQUEST_TIMEOUT_MILLISECONDS = 15_000;
export const MAXIMUM_FOLDER_PHOTOS = 200;

export type DriveFolderPicture = { id: string; name: string };

export type DriveFolderFailure = 'not_visible' | 'unreachable';

export class DriveFolderError extends Error {
  constructor(readonly reason: DriveFolderFailure) {
    super(reason);
    this.name = 'DriveFolderError';
  }
}

function decodeHtmlText(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

/** Pulls the pictures out of the folder page. Files of other kinds and sub-folders are skipped. */
export function readFolderPictures(page: string): DriveFolderPicture[] {
  const pictures: DriveFolderPicture[] = [];
  for (const entry of page.split(ENTRY_SEPARATOR).slice(1)) {
    const id = entry.slice(0, entry.indexOf('"'));
    const mimeType = MIME_TYPE_PATTERN.exec(entry)?.[1];
    const title = TITLE_PATTERN.exec(entry)?.[1];
    if (
      FILE_ID_PATTERN.test(id) &&
      mimeType !== undefined &&
      PICTURE_TYPES.has(mimeType) &&
      title !== undefined
    ) {
      pictures.push({ id, name: decodeHtmlText(title) });
    }
  }
  return pictures;
}

/**
 * The pictures directly inside a folder (not sub-folders), by file name.
 * folderId must come from parseDriveFolderId.
 */
export async function listFolderPictures(
  folderId: string,
): Promise<{ pictures: DriveFolderPicture[]; truncated: boolean }> {
  let response: Response;
  try {
    response = await fetch(
      `${FOLDER_PAGE_URL}?${new URLSearchParams({ id: folderId }).toString()}`,
      {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS),
      },
    );
  } catch {
    throw new DriveFolderError('unreachable');
  }
  // 404: the folder does not exist, or is not shared with "Anyone with the link".
  if (response.status === 404) {
    throw new DriveFolderError('not_visible');
  }
  if (!response.ok) {
    throw new DriveFolderError('unreachable');
  }
  const page = await response.text().catch(() => '');
  // A sign-in page instead of the folder means it is not shared.
  if (!page.includes(FOLDER_PAGE_MARKER)) {
    throw new DriveFolderError('not_visible');
  }

  const pictures = readFolderPictures(page);
  return {
    pictures: pictures.slice(0, MAXIMUM_FOLDER_PHOTOS),
    truncated: pictures.length > MAXIMUM_FOLDER_PHOTOS,
  };
}
