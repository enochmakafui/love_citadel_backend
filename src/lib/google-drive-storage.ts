import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { z } from 'zod';
import { AppError } from '../http/errors.js';
import {
  buildDriveFileUrl,
  parseDriveFileId,
  type FileStorage,
  type StoredFileKind,
} from './file-storage.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

// Everything is kept in one folder the app creates in the church's Drive. The
// app only ever sees files it made itself (the drive.file permission).
export const DRIVE_ROOT_FOLDER_NAME = 'Love Citadel Uploads';

// A little early, so a token never runs out in the middle of an upload.
const TOKEN_EXPIRY_MARGIN_MILLISECONDS = 60_000;

const MIME_TYPE_BY_KIND: Record<StoredFileKind, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

const EXTENSION_BY_KIND: Record<StoredFileKind, string> = {
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
  pdf: 'pdf',
};

const tokenResponseSchema = z.object({ access_token: z.string(), expires_in: z.number() });
const fileIdResponseSchema = z.object({ id: z.string().min(1) });
const folderSearchResponseSchema = z.object({ files: z.array(fileIdResponseSchema) });

export type GoogleDriveCredentials = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
};

type GoogleDriveStorageOptions = {
  credentials: GoogleDriveCredentials;
  logger: Logger;
  // Injectable so tests never call Google.
  fetchImplementation?: typeof fetch;
  currentTime?: () => number;
};

/** A failed call to Google. Carries the status and Google's reason, never a secret. */
class GoogleDriveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleDriveError';
  }
}

async function describeFailure(response: Response): Promise<string> {
  const body = await response.text().catch(() => '');
  return `Google answered ${String(response.status)}: ${body.slice(0, 300)}`;
}

/**
 * Keeps uploaded files in the church's Google Drive. The record in the
 * database stores only the public address of the file (see buildDriveFileUrl),
 * so nothing is written to the server and nothing is lost when it is redeployed.
 *
 * Signs in with a refresh token for the church's own Google account, so the
 * files belong to that account and use its storage.
 */
export function createGoogleDriveStorage(options: GoogleDriveStorageOptions): FileStorage {
  const { credentials, logger } = options;
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const currentTime = options.currentTime ?? Date.now;

  let cachedToken: { value: string; expiresAt: number } | null = null;
  // Shared by uploads that start together, so the folder is only created once.
  let rootFolderRequest: Promise<string> | null = null;

  async function getAccessToken(): Promise<string> {
    if (cachedToken !== null && cachedToken.expiresAt > currentTime()) {
      return cachedToken.value;
    }
    const response = await fetchImplementation(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        refresh_token: credentials.refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    if (!response.ok) {
      throw new GoogleDriveError(response.status, await describeFailure(response));
    }
    const token = tokenResponseSchema.parse(await response.json());
    cachedToken = {
      value: token.access_token,
      expiresAt: currentTime() + token.expires_in * 1000 - TOKEN_EXPIRY_MARGIN_MILLISECONDS,
    };
    return token.access_token;
  }

  async function callDrive(url: string, init: RequestInit): Promise<Response> {
    const accessToken = await getAccessToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${accessToken}`);
    const response = await fetchImplementation(url, { ...init, headers });
    if (!response.ok) {
      throw new GoogleDriveError(response.status, await describeFailure(response));
    }
    return response;
  }

  function jsonRequest(body: unknown): RequestInit {
    return {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
  }

  async function findOrCreateRootFolder(): Promise<string> {
    const query =
      `name = '${DRIVE_ROOT_FOLDER_NAME}' and mimeType = '${FOLDER_MIME_TYPE}'` +
      ' and trashed = false';
    const search = await callDrive(
      `${DRIVE_API}/files?q=${encodeURIComponent(query)}&fields=files(id)&pageSize=1`,
      { method: 'GET' },
    );
    const existing = folderSearchResponseSchema.parse(await search.json()).files[0];
    if (existing !== undefined) {
      return existing.id;
    }
    const created = await callDrive(
      `${DRIVE_API}/files?fields=id`,
      jsonRequest({ name: DRIVE_ROOT_FOLDER_NAME, mimeType: FOLDER_MIME_TYPE }),
    );
    return fileIdResponseSchema.parse(await created.json()).id;
  }

  function getRootFolderId(): Promise<string> {
    rootFolderRequest ??= findOrCreateRootFolder().catch((error: unknown) => {
      // A failed attempt must not be remembered, or every upload would fail until a restart.
      rootFolderRequest = null;
      throw error;
    });
    return rootFolderRequest;
  }

  async function deleteFile(fileId: string): Promise<void> {
    try {
      await callDrive(`${DRIVE_API}/files/${fileId}`, { method: 'DELETE' });
    } catch (error) {
      // Already gone is the outcome we wanted.
      if (error instanceof GoogleDriveError && error.status === 404) {
        return;
      }
      throw error;
    }
  }

  async function uploadFile(file: {
    bytes: Buffer;
    kind: StoredFileKind;
    folder: string;
    parentId: string;
  }): Promise<string> {
    const boundary = `love-citadel-${randomUUID()}`;
    const metadata = {
      name: `${file.folder}-${randomUUID()}.${EXTENSION_BY_KIND[file.kind]}`,
      parents: [file.parentId],
    };
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
          `${JSON.stringify(metadata)}\r\n` +
          `--${boundary}\r\nContent-Type: ${MIME_TYPE_BY_KIND[file.kind]}\r\n\r\n`,
      ),
      file.bytes,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    const response = await callDrive(`${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    return fileIdResponseSchema.parse(await response.json()).id;
  }

  return {
    async save({ bytes, kind, folder }) {
      try {
        const parentId = await getRootFolderId();
        const fileId = await uploadFile({ bytes, kind, folder, parentId });
        try {
          // Anyone with the address may view it: the website shows these files to visitors.
          await callDrive(
            `${DRIVE_API}/files/${fileId}/permissions`,
            jsonRequest({ role: 'reader', type: 'anyone' }),
          );
        } catch (error) {
          // Never leave a private, unreachable file behind.
          await deleteFile(fileId).catch(() => undefined);
          throw error;
        }
        return buildDriveFileUrl(fileId, kind);
      } catch (error) {
        logger.error({ err: error, folder }, 'Saving a file to Google Drive failed');
        throw new AppError(
          'service_unavailable',
          'The file could not be saved. Please try again in a moment.',
        );
      }
    },

    async remove(url) {
      const fileId = parseDriveFileId(url);
      if (fileId === null) {
        return;
      }
      try {
        await deleteFile(fileId);
      } catch (error) {
        // The record is already gone; a leftover file is harmless and the person should not see an error.
        logger.warn({ err: error }, 'Removing a file from Google Drive failed');
      }
    },
  };
}
