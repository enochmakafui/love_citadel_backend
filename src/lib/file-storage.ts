import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../http/errors.js';

// Where uploaded files are served from. Records in the database keep only
// this kind of reference (e.g. '/api/files/gallery/<id>.webp'), never the bytes.
export const FILES_URL_PREFIX = '/api/files';

export const UPLOAD_FOLDERS = ['gallery', 'receipts', 'events', 'announcements'] as const;
export type UploadFolder = (typeof UPLOAD_FOLDERS)[number];

export type StoredFileKind = 'jpeg' | 'png' | 'webp' | 'pdf';

const EXTENSION_BY_KIND: Record<StoredFileKind, string> = {
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
  pdf: 'pdf',
};

/**
 * Keeps uploaded files. Only the local-disk version exists today (decided
 * 2026-11-30); a cloud version (S3, R2, Cloudinary...) implements the same
 * two methods and nothing else changes.
 */
export type FileStorage = {
  save(file: { bytes: Buffer; kind: StoredFileKind; folder: UploadFolder }): Promise<string>;
  /** Removes a file this storage saved. Unknown references are ignored. */
  remove(url: string): Promise<void>;
};

/** A file kept on this server's disk (local development only). */
export function isLocalFileUrl(url: string): boolean {
  const pattern = new RegExp(
    `^${FILES_URL_PREFIX}/(${UPLOAD_FOLDERS.join('|')})/[0-9a-f-]{36}\\.(jpg|png|webp|pdf)$`,
  );
  return pattern.test(url);
}

// Google Drive ids are URL-safe letters, digits, '-' and '_'.
const DRIVE_FILE_ID = '([A-Za-z0-9_-]{10,128})';
const DRIVE_IMAGE_URL = new RegExp(`^https://lh3\\.googleusercontent\\.com/d/${DRIVE_FILE_ID}$`);
const DRIVE_DOCUMENT_URL = new RegExp(
  `^https://drive\\.google\\.com/file/d/${DRIVE_FILE_ID}/view$`,
);

/**
 * The address stored on a record for a file kept in Google Drive. Pictures use
 * the image host so an <img> can show them; a PDF can only be opened in
 * Drive's viewer.
 */
export function buildDriveFileUrl(fileId: string, kind: StoredFileKind): string {
  return kind === 'pdf'
    ? `https://drive.google.com/file/d/${fileId}/view`
    : `https://lh3.googleusercontent.com/d/${fileId}`;
}

/** The Drive file id inside a reference built by buildDriveFileUrl, or null for anything else. */
export function parseDriveFileId(url: string): string | null {
  return DRIVE_IMAGE_URL.exec(url)?.[1] ?? DRIVE_DOCUMENT_URL.exec(url)?.[1] ?? null;
}

/**
 * True for a reference this API handed out (a local file or a Drive file), so
 * records cannot point a visitor's browser at another site.
 */
export function isStoredFileUrl(url: string): boolean {
  return isLocalFileUrl(url) || parseDriveFileId(url) !== null;
}

/**
 * Recognises a file by its first bytes ("magic number"), not by the name or
 * the Content-Type the browser claims, so a script renamed to .jpg is refused.
 */
export function detectFileKind(bytes: Buffer): StoredFileKind | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'png';
  }
  if (
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'pdf';
  }
  return null;
}

export function createLocalDiskStorage(directory: string): FileStorage {
  const root = path.resolve(directory);

  return {
    async save({ bytes, kind, folder }) {
      const fileName = `${randomUUID()}.${EXTENSION_BY_KIND[kind]}`;
      await mkdir(path.join(root, folder), { recursive: true });
      await writeFile(path.join(root, folder, fileName), bytes, { flag: 'wx' });
      return `${FILES_URL_PREFIX}/${folder}/${fileName}`;
    },
    async remove(url) {
      if (!isLocalFileUrl(url)) {
        return;
      }
      const relativePath = url.slice(FILES_URL_PREFIX.length + 1);
      await rm(path.join(root, relativePath), { force: true });
    },
  };
}

/**
 * Used in production until Google Drive is set up. Nothing is written to the
 * server's disk, because the host erases it on every deploy.
 */
export function createUnavailableStorage(): FileStorage {
  return {
    save() {
      return Promise.reject(
        new AppError('service_unavailable', 'File uploads are not set up yet.'),
      );
    },
    remove() {
      return Promise.resolve();
    },
  };
}
