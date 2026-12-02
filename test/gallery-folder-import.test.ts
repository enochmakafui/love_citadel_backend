import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AuditAction, StaffRole } from '../src/generated/prisma/enums.js';
import { MAXIMUM_FOLDER_PHOTOS } from '../src/lib/google-drive-folder.js';
import {
  createSignedInStaff,
  createTestDatabase,
  readErrorResponse,
  resetDatabase,
  startTestApp,
} from './helpers.js';

const database = createTestDatabase();
const API_KEY = 'test-only-google-api-key-0123456789';
const FOLDER_ID = '1FolderIdFolderIdFolderId';
const FOLDER_URL = `https://drive.google.com/drive/folders/${FOLDER_ID}?usp=sharing`;
const IMPORT_URL = '/api/gallery/import-folder';

const resultSchema = z.object({
  found: z.number(),
  newCount: z.number(),
  alreadyAddedCount: z.number(),
  truncated: z.boolean(),
  sampleNames: z.array(z.string()),
  createdCount: z.number(),
});

function picture(index: number) {
  return { id: `PictureId${String(index).padStart(4, '0')}abc`, name: `IMG_${String(index)}.jpg` };
}

function answerWith(files: { id: string; name: string }[], nextPageToken?: string) {
  return new Response(
    JSON.stringify({ files, ...(nextPageToken === undefined ? {} : { nextPageToken }) }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

// supertest talks to the app over http, so only the app's own calls to Google
// go through fetch.
function mockDrive(...responses: (Response | Error)[]) {
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  for (const next of responses) {
    if (next instanceof Error) {
      fetchSpy.mockRejectedValueOnce(next);
    } else {
      fetchSpy.mockResolvedValueOnce(next);
    }
  }
  return fetchSpy;
}

const details = { album: 'Sunday', caption: 'Praise', isPublished: true };

beforeEach(async () => {
  await resetDatabase(database);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await database.$disconnect();
});

async function signedInMediaHead() {
  return createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
}

describe('POST /api/gallery/import-folder', () => {
  it('previews a folder without saving anything', async () => {
    const { authorization } = await signedInMediaHead();
    const app = await startTestApp(database, { googleDriveApiKey: API_KEY });
    const fetchSpy = mockDrive(answerWith([picture(1), picture(2), picture(3)]));

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send({ ...details, folderUrl: FOLDER_URL, confirm: false });

    expect(response.status).toBe(200);
    expect(resultSchema.parse(response.body)).toMatchObject({
      found: 3,
      newCount: 3,
      alreadyAddedCount: 0,
      createdCount: 0,
      truncated: false,
      sampleNames: ['IMG_1.jpg', 'IMG_2.jpg', 'IMG_3.jpg'],
    });
    expect(await database.galleryPhoto.count()).toBe(0);
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining(encodeURIComponent(`'${FOLDER_ID}' in parents`)),
      expect.anything(),
    );
  });

  it('imports the pictures with the album, caption, thumbnails and one audit entry', async () => {
    const { user, authorization } = await signedInMediaHead();
    const app = await startTestApp(database, { googleDriveApiKey: API_KEY });
    mockDrive(answerWith([picture(1), picture(2), picture(3)]));

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send({ ...details, folderUrl: FOLDER_URL, confirm: true });

    expect(response.status).toBe(200);
    expect(resultSchema.parse(response.body).createdCount).toBe(3);
    const photos = await database.galleryPhoto.findMany({ orderBy: { imageUrl: 'asc' } });
    expect(photos).toHaveLength(3);
    expect(photos[0]).toMatchObject({
      imageUrl: `https://lh3.googleusercontent.com/d/${picture(1).id}`,
      thumbnailUrl: `https://drive.google.com/thumbnail?id=${picture(1).id}&sz=w400`,
      album: 'Sunday',
      caption: 'Praise',
      isPublished: true,
      uploadedById: user.id,
    });
    const auditEntries = await database.auditLogEntry.findMany({
      where: { action: AuditAction.GALLERY_PHOTOS_IMPORTED },
    });
    expect(auditEntries).toHaveLength(1);
    const logged = JSON.stringify(auditEntries);
    expect(logged).not.toContain(FOLDER_ID);
    expect(logged).not.toContain(API_KEY);
  });

  it('skips photos already in the gallery when the same folder is imported again', async () => {
    const { authorization } = await signedInMediaHead();
    const app = await startTestApp(database, { googleDriveApiKey: API_KEY });
    const body = { ...details, folderUrl: FOLDER_URL, confirm: true };
    mockDrive(answerWith([picture(1), picture(2), picture(3)]));
    await request(app).post(IMPORT_URL).set('Authorization', authorization).send(body);
    mockDrive(answerWith([picture(1), picture(2), picture(3)]));

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send(body);

    expect(resultSchema.parse(response.body)).toMatchObject({
      newCount: 0,
      alreadyAddedCount: 3,
      createdCount: 0,
    });
    expect(await database.galleryPhoto.count()).toBe(3);
  });

  it('handles only the first 200 pictures and says it stopped', async () => {
    const { authorization } = await signedInMediaHead();
    const app = await startTestApp(database, { googleDriveApiKey: API_KEY });
    const firstPage = Array.from({ length: 100 }, (_item, index) => picture(index));
    const secondPage = Array.from({ length: 100 }, (_item, index) => picture(100 + index));
    mockDrive(
      answerWith(firstPage, 'page-two'),
      answerWith(secondPage, 'page-three'),
      answerWith([picture(200), picture(201)]),
    );

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send({ ...details, folderUrl: FOLDER_URL, confirm: false });

    expect(resultSchema.parse(response.body)).toMatchObject({
      found: MAXIMUM_FOLDER_PHOTOS,
      truncated: true,
    });
  });

  it.each([
    [
      'a link to one file',
      'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view',
      'That is a link to one file.',
    ],
    ['random text', 'my photos', 'Paste the Google Drive link of the folder'],
    [
      'another website',
      'https://example.com/drive/folders/1FolderIdFolderIdFolderId',
      'Paste the Google Drive link of the folder',
    ],
  ])('refuses %s', async (_name, folderUrl, message) => {
    const { authorization } = await signedInMediaHead();
    const app = await startTestApp(database, { googleDriveApiKey: API_KEY });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send({ ...details, folderUrl, confirm: false });

    expect(response.status).toBe(400);
    expect(readErrorResponse(response.body).message).toContain(message);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses an empty folder', async () => {
    const { authorization } = await signedInMediaHead();
    const app = await startTestApp(database, { googleDriveApiKey: API_KEY });
    mockDrive(answerWith([]));

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send({ ...details, folderUrl: FOLDER_URL, confirm: false });

    expect(response.status).toBe(400);
    expect(readErrorResponse(response.body).message).toContain('has no pictures');
  });

  it('explains how to share the folder when Google cannot find it', async () => {
    const { authorization } = await signedInMediaHead();
    const app = await startTestApp(database, { googleDriveApiKey: API_KEY });
    mockDrive(new Response('{}', { status: 404 }));

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send({ ...details, folderUrl: FOLDER_URL, confirm: false });

    expect(response.status).toBe(404);
    expect(readErrorResponse(response.body).message).toContain('Anyone with the link');
    expect(JSON.stringify(response.body)).not.toContain(API_KEY);
  });

  it.each([
    ['Google refuses the key', new Response('{}', { status: 403 })],
    ['Google cannot be reached', new Error(`network down for key=${API_KEY}`)],
  ])('answers 503 when %s, without leaking the key', async (_name, failure) => {
    const { authorization } = await signedInMediaHead();
    const app = await startTestApp(database, { googleDriveApiKey: API_KEY });
    mockDrive(failure);

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send({ ...details, folderUrl: FOLDER_URL, confirm: false });

    expect(response.status).toBe(503);
    expect(JSON.stringify(response.body)).not.toContain(API_KEY);
  });

  it('says it is not set up when no API key is configured', async () => {
    const { authorization } = await signedInMediaHead();
    const app = await startTestApp(database);

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send({ ...details, folderUrl: FOLDER_URL, confirm: false });

    expect(response.status).toBe(503);
    expect(readErrorResponse(response.body).message).toContain('not set up yet');
  });

  it('is refused to the Secretary', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database, { googleDriveApiKey: API_KEY });

    const response = await request(app)
      .post(IMPORT_URL)
      .set('Authorization', authorization)
      .send({ ...details, folderUrl: FOLDER_URL, confirm: true });

    expect(response.status).toBe(403);
  });
});
