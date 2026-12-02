import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../src/config/environment.js';
import { AppError } from '../src/http/errors.js';
import { createFileStorage } from '../src/lib/create-file-storage.js';
import { isStoredFileUrl } from '../src/lib/file-storage.js';
import { createGoogleDriveStorage } from '../src/lib/google-drive-storage.js';

const logger = pino({ level: 'silent' });
const CREDENTIALS = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  refreshToken: 'refresh',
};
const PHOTO_BYTES = Buffer.from('photo-bytes-for-test');
const FOLDER_ID = 'folderId0001';
const FILE_ID = 'driveFileId0001';

type RecordedCall = { url: string; method: string; headers: Headers; body: string };

type FakeDriveOptions = {
  existingFolder?: boolean;
  failPermission?: boolean;
  failUpload?: boolean;
  deleteStatus?: number;
};

function readBody(body: RequestInit['body']): string {
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof Uint8Array) return Buffer.from(body).toString();
  return '';
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/** Stands in for Google: answers the handful of calls the storage makes and records them. */
function createFakeDrive(options: FakeDriveOptions = {}) {
  const calls: RecordedCall[] = [];
  const fakeFetch: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    const body = readBody(init?.body);
    calls.push({ url, method, headers: new Headers(init?.headers), body });

    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      return Promise.resolve(jsonResponse({ access_token: 'access-token', expires_in: 3600 }));
    }
    if (url.includes('/upload/drive/v3/files')) {
      return Promise.resolve(
        options.failUpload === true
          ? jsonResponse({ error: 'quota exceeded for secret-detail' }, 403)
          : jsonResponse({ id: FILE_ID }),
      );
    }
    if (url.includes('/permissions')) {
      return Promise.resolve(
        options.failPermission === true ? jsonResponse({}, 500) : jsonResponse({ id: 'anyone' }),
      );
    }
    if (method === 'DELETE') {
      return Promise.resolve(new Response(null, { status: options.deleteStatus ?? 204 }));
    }
    if (method === 'GET' && url.includes('/drive/v3/files?q=')) {
      return Promise.resolve(
        jsonResponse({ files: options.existingFolder === true ? [{ id: FOLDER_ID }] : [] }),
      );
    }
    if (method === 'POST' && url.includes('/drive/v3/files')) {
      return Promise.resolve(jsonResponse({ id: FOLDER_ID }));
    }
    return Promise.resolve(jsonResponse({}, 404));
  };
  return {
    calls,
    fetch: fakeFetch,
    storage: createGoogleDriveStorage({
      credentials: CREDENTIALS,
      logger,
      fetchImplementation: fakeFetch,
    }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Google Drive storage', () => {
  it('uploads a photo into the church folder, makes it viewable and returns its address', async () => {
    const { storage, calls } = createFakeDrive();

    const url = await storage.save({ bytes: PHOTO_BYTES, kind: 'webp', folder: 'gallery' });

    expect(url).toBe(`https://lh3.googleusercontent.com/d/${FILE_ID}`);
    const folderCreation = calls.find((call) => call.url.endsWith('/drive/v3/files?fields=id'));
    expect(folderCreation?.body).toContain('"name":"Love Citadel Uploads"');
    const upload = calls.find((call) => call.url.includes('/upload/drive/v3/files'));
    expect(upload?.headers.get('authorization')).toBe('Bearer access-token');
    expect(upload?.headers.get('content-type')).toMatch(/^multipart\/related; boundary=/);
    expect(upload?.body).toContain(`"parents":["${FOLDER_ID}"]`);
    expect(upload?.body).toMatch(/"name":"gallery-[0-9a-f-]{36}\.webp"/);
    expect(upload?.body).toContain('Content-Type: image/webp');
    expect(upload?.body).toContain(PHOTO_BYTES.toString());
    const sharing = calls.find((call) => call.url.includes(`/files/${FILE_ID}/permissions`));
    expect(JSON.parse(sharing?.body ?? '{}')).toEqual({ role: 'reader', type: 'anyone' });
  });

  it('opens a PDF receipt in the Drive viewer', async () => {
    const { storage } = createFakeDrive();

    const url = await storage.save({
      bytes: Buffer.from('%PDF-1.4'),
      kind: 'pdf',
      folder: 'receipts',
    });

    expect(url).toBe(`https://drive.google.com/file/d/${FILE_ID}/view`);
  });

  it('reuses an existing folder and one sign-in for later uploads', async () => {
    const { storage, calls } = createFakeDrive({ existingFolder: true });

    await storage.save({ bytes: PHOTO_BYTES, kind: 'jpeg', folder: 'events' });
    await storage.save({ bytes: PHOTO_BYTES, kind: 'jpeg', folder: 'events' });

    expect(
      calls.filter((call) => call.url.startsWith('https://oauth2.googleapis.com')).length,
    ).toBe(1);
    expect(calls.filter((call) => call.url.includes('/drive/v3/files?q=')).length).toBe(1);
    expect(calls.filter((call) => call.url.endsWith('/drive/v3/files?fields=id')).length).toBe(0);
  });

  it('creates the folder once when uploads start together', async () => {
    const { storage, calls } = createFakeDrive();

    await Promise.all([
      storage.save({ bytes: PHOTO_BYTES, kind: 'png', folder: 'gallery' }),
      storage.save({ bytes: PHOTO_BYTES, kind: 'png', folder: 'gallery' }),
    ]);

    expect(calls.filter((call) => call.url.endsWith('/drive/v3/files?fields=id')).length).toBe(1);
  });

  it('deletes the file and reports a friendly error when it cannot be shared', async () => {
    const { storage, calls } = createFakeDrive({ failPermission: true });

    const failure = await storage
      .save({ bytes: PHOTO_BYTES, kind: 'webp', folder: 'gallery' })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AppError);
    expect(failure).toMatchObject({
      code: 'service_unavailable',
      message: 'The file could not be saved. Please try again in a moment.',
    });
    expect(
      calls.some((call) => call.method === 'DELETE' && call.url.endsWith(`/files/${FILE_ID}`)),
    ).toBe(true);
  });

  it("never shows Google's own error text to the person", async () => {
    const { storage } = createFakeDrive({ failUpload: true });

    const failure = await storage
      .save({ bytes: PHOTO_BYTES, kind: 'webp', folder: 'gallery' })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: 'service_unavailable' });
    expect(failure instanceof Error ? failure.message : '').not.toContain('secret-detail');
  });

  it('removes a file from Drive and treats an already-deleted one as done', async () => {
    const removed = createFakeDrive();
    const alreadyGone = createFakeDrive({ deleteStatus: 404 });
    const url = `https://lh3.googleusercontent.com/d/${FILE_ID}`;

    await removed.storage.remove(url);
    await expect(alreadyGone.storage.remove(url)).resolves.toBeUndefined();

    expect(
      removed.calls.some(
        (call) => call.method === 'DELETE' && call.url.endsWith(`/files/${FILE_ID}`),
      ),
    ).toBe(true);
  });

  it('never fails the caller when Drive cannot delete, and ignores addresses that are not its own', async () => {
    const broken = createFakeDrive({ deleteStatus: 500 });
    const untouched = createFakeDrive();

    await expect(
      broken.storage.remove(`https://lh3.googleusercontent.com/d/${FILE_ID}`),
    ).resolves.toBeUndefined();
    await untouched.storage.remove('https://evil.example.com/photo.jpg');
    await untouched.storage.remove('/api/files/gallery/not-a-drive-file.webp');

    expect(untouched.calls).toEqual([]);
  });
});

describe('stored file addresses', () => {
  it('accepts only addresses this API hands out', () => {
    expect(isStoredFileUrl(`https://lh3.googleusercontent.com/d/${FILE_ID}`)).toBe(true);
    expect(isStoredFileUrl(`https://drive.google.com/file/d/${FILE_ID}/view`)).toBe(true);
    expect(isStoredFileUrl('/api/files/gallery/0194a7e0-0000-7000-8000-000000000000.webp')).toBe(
      true,
    );

    expect(isStoredFileUrl('https://evil.example.com/photo.jpg')).toBe(false);
    expect(isStoredFileUrl(`http://lh3.googleusercontent.com/d/${FILE_ID}`)).toBe(false);
    expect(isStoredFileUrl(`https://lh3.googleusercontent.com/d/${FILE_ID}?download`)).toBe(false);
    expect(isStoredFileUrl(`https://lh3.googleusercontent.com.evil.example/d/${FILE_ID}`)).toBe(
      false,
    );
    expect(isStoredFileUrl('https://lh3.googleusercontent.com/d/short')).toBe(false);
  });
});

describe('choosing where files are kept', () => {
  const baseEnvironment = {
    UPLOADS_DIRECTORY: path.join(
      mkdtempSync(path.join(tmpdir(), 'love-citadel-storage-')),
      'uploads',
    ),
    GOOGLE_DRIVE_CLIENT_ID: undefined,
    GOOGLE_DRIVE_CLIENT_SECRET: undefined,
    GOOGLE_DRIVE_REFRESH_TOKEN: undefined,
  };

  it('refuses uploads in production until Google Drive is set up, instead of using the disk', async () => {
    const storage = createFileStorage({ ...baseEnvironment, NODE_ENV: 'production' }, logger);

    await expect(
      storage.save({ bytes: PHOTO_BYTES, kind: 'webp', folder: 'gallery' }),
    ).rejects.toMatchObject({
      code: 'service_unavailable',
      message: 'File uploads are not set up yet.',
    });
  });

  it('keeps files on disk during development', async () => {
    const storage = createFileStorage({ ...baseEnvironment, NODE_ENV: 'development' }, logger);

    const url = await storage.save({ bytes: PHOTO_BYTES, kind: 'webp', folder: 'gallery' });

    expect(url).toMatch(/^\/api\/files\/gallery\/[0-9a-f-]{36}\.webp$/);
  });

  it('uses Google Drive whenever it is set up, even in production', async () => {
    const fake = createFakeDrive();
    vi.stubGlobal('fetch', fake.fetch);
    const storage = createFileStorage(
      {
        ...baseEnvironment,
        NODE_ENV: 'production',
        GOOGLE_DRIVE_CLIENT_ID: 'id',
        GOOGLE_DRIVE_CLIENT_SECRET: 'secret',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'refresh',
      },
      logger,
    );

    const url = await storage.save({ bytes: PHOTO_BYTES, kind: 'webp', folder: 'gallery' });

    expect(url).toBe(`https://lh3.googleusercontent.com/d/${FILE_ID}`);
  });
});

describe('Google Drive settings', () => {
  const requiredSettings = {
    NODE_ENV: 'production',
    PORT: '8080',
    DATABASE_URL: 'postgresql://user:password@localhost:5432/db',
    CORS_ALLOWED_ORIGINS: 'https://example.org',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
    FRONTEND_URL: 'https://example.org',
  };

  it('accepts none of them or all of them', () => {
    expect(() => parseEnvironment(requiredSettings)).not.toThrow();
    expect(() =>
      parseEnvironment({
        ...requiredSettings,
        GOOGLE_DRIVE_CLIENT_ID: 'id',
        GOOGLE_DRIVE_CLIENT_SECRET: 'secret',
        GOOGLE_DRIVE_REFRESH_TOKEN: 'refresh',
      }),
    ).not.toThrow();
  });

  it('names the missing ones when only some are set', () => {
    expect(() => parseEnvironment({ ...requiredSettings, GOOGLE_DRIVE_CLIENT_ID: 'id' })).toThrow(
      /GOOGLE_DRIVE_CLIENT_SECRET[\s\S]*GOOGLE_DRIVE_REFRESH_TOKEN/,
    );
  });
});
