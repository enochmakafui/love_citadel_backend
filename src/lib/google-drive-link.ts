// Pictures and receipts are not uploaded to this API. Staff keep them in the
// church's Google Drive, shared as "anyone with the link", and paste the share
// link. Only a normalised link is saved, so a record can never point a
// visitor's browser at another site.

// Google Drive ids are URL-safe letters, digits, '-' and '_'.
const FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;
const FILE_PATH_PATTERN = /^\/file\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,128})(?:\/|$)/;
const IMAGE_PATH_PATTERN = /^\/d\/([A-Za-z0-9_-]{10,128})$/;
const FOLDER_PATH_PATTERN = /^\/drive\/(?:u\/\d+\/)?folders\//;
const FOLDER_ID_PATH_PATTERN = /^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{10,128})(?:\/|$)/;
// Older share links keep the id in the query: /open?id=, /uc?id=, /thumbnail?id=
const QUERY_ID_PATHS = new Set(['/open', '/uc', '/thumbnail']);

function readLink(link: string): URL | null {
  try {
    const url = new URL(link.trim());
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** True for a link to a whole Drive folder, which cannot be shown as a picture. */
export function isDriveFolderLink(link: string): boolean {
  const url = readLink(link);
  return (
    url !== null && url.hostname === 'drive.google.com' && FOLDER_PATH_PATTERN.test(url.pathname)
  );
}

/**
 * The folder id inside a Drive folder link, or null when it is not one. The id
 * is matched against a strict pattern because it is later put into a Google
 * query: nothing a person types can change that query.
 */
export function parseDriveFolderId(link: string): string | null {
  const url = readLink(link);
  if (url === null || url.hostname !== 'drive.google.com') {
    return null;
  }
  return FOLDER_ID_PATH_PATTERN.exec(url.pathname)?.[1] ?? null;
}

/**
 * The file id inside any common Drive share link, or null when the text is not
 * a link to a Drive file (another site, a folder, a typo).
 */
export function parseDriveFileId(link: string): string | null {
  const url = readLink(link);
  if (url === null) {
    return null;
  }
  if (url.hostname === 'lh3.googleusercontent.com') {
    return IMAGE_PATH_PATTERN.exec(url.pathname)?.[1] ?? null;
  }
  if (url.hostname !== 'drive.google.com') {
    return null;
  }
  const fromPath = FILE_PATH_PATTERN.exec(url.pathname)?.[1];
  if (fromPath !== undefined) {
    return fromPath;
  }
  const fromQuery = QUERY_ID_PATHS.has(url.pathname) ? url.searchParams.get('id') : null;
  return fromQuery !== null && FILE_ID_PATTERN.test(fromQuery) ? fromQuery : null;
}

/** An address an <img> can show (the file must be shared with anyone who has the link). */
export function buildDriveImageUrl(fileId: string): string {
  return `https://lh3.googleusercontent.com/d/${fileId}`;
}

/** The Drive viewer page, for receipts that may be a photo or a PDF. */
export function buildDriveViewUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${fileId}/view`;
}

/** A small version of a picture, so the gallery grid loads quickly on a phone. */
export function buildDriveThumbnailUrl(fileId: string): string {
  return `https://drive.google.com/thumbnail?id=${fileId}&sz=w400`;
}
