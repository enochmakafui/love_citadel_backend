import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { StaffRole } from '../src/generated/prisma/enums.js';
import { createUnavailableStorage, type FileStorage } from '../src/lib/file-storage.js';
import {
  createSignedInStaff,
  createTestDatabase,
  readErrorResponse,
  resetDatabase,
  startTestApp,
  TINY_WEBP,
} from './helpers.js';

const database = createTestDatabase();

// The smallest files each format recognises by its first bytes.
const TINY_PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
const SCRIPT_PRETENDING_TO_BE_A_PHOTO = Buffer.from('<script>alert(1)</script>');

const uploadResponseSchema = z.object({ url: z.string() });

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('POST /api/uploads', () => {
  it('keeps a gallery photo and serves it back from /api/files', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/uploads?folder=gallery')
      .set('Authorization', authorization)
      .set('Content-Type', 'image/webp')
      .send(TINY_WEBP);

    expect(response.status).toBe(201);
    const { url } = uploadResponseSchema.parse(response.body);
    expect(url).toMatch(/^\/api\/files\/gallery\/[0-9a-f-]{36}\.webp$/);
    const served = await request(app).get(url).buffer(true);
    expect(served.status).toBe(200);
    expect(Buffer.compare(z.instanceof(Buffer).parse(served.body), TINY_WEBP)).toBe(0);
  });

  it('hands back the address the storage chose, and a record can keep it', async () => {
    const driveAddress = 'https://lh3.googleusercontent.com/d/driveFileId0001';
    const driveStorage: FileStorage = {
      save: () => Promise.resolve(driveAddress),
      remove: () => Promise.resolve(),
    };
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database, { fileStorage: driveStorage });

    const upload = await request(app)
      .post('/api/uploads?folder=events')
      .set('Authorization', authorization)
      .set('Content-Type', 'image/webp')
      .send(TINY_WEBP);
    const event = await request(app)
      .post('/api/events')
      .set('Authorization', authorization)
      .send({
        title: 'Youth Camp',
        description: 'Three days of worship.',
        category: null,
        startDate: '2026-12-18',
        endDate: null,
        startTime: null,
        endTime: null,
        venue: 'Church auditorium',
        imageUrl: uploadResponseSchema.parse(upload.body).url,
        isPublished: false,
      });

    expect(upload.status).toBe(201);
    expect(uploadResponseSchema.parse(upload.body).url).toBe(driveAddress);
    expect(event.status).toBe(201);
    expect(z.object({ imageUrl: z.string() }).parse(event.body).imageUrl).toBe(driveAddress);
  });

  it('answers 503 instead of writing to the server when storage is not set up', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
    const app = await startTestApp(database, { fileStorage: createUnavailableStorage() });

    const response = await request(app)
      .post('/api/uploads?folder=gallery')
      .set('Authorization', authorization)
      .set('Content-Type', 'image/webp')
      .send(TINY_WEBP);

    expect(response.status).toBe(503);
    expect(readErrorResponse(response.body).message).toBe('File uploads are not set up yet.');
  });

  it('checks the real file type, not the name or Content-Type', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
    const app = await startTestApp(database);

    const script = await request(app)
      .post('/api/uploads?folder=gallery')
      .set('Authorization', authorization)
      .set('Content-Type', 'image/jpeg')
      .send(SCRIPT_PRETENDING_TO_BE_A_PHOTO);
    const pdfInGallery = await request(app)
      .post('/api/uploads?folder=gallery')
      .set('Authorization', authorization)
      .set('Content-Type', 'application/pdf')
      .send(TINY_PDF);

    expect(script.status).toBe(400);
    expect(readErrorResponse(script.body).message).toBe('Upload a photo (JPEG, PNG or WebP).');
    expect(pdfInGallery.status).toBe(400);
  });

  it('lets the Treasurer upload a PDF receipt', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/uploads?folder=receipts')
      .set('Authorization', authorization)
      .set('Content-Type', 'application/pdf')
      .send(TINY_PDF);

    expect(response.status).toBe(201);
    expect(uploadResponseSchema.parse(response.body).url).toMatch(/\.pdf$/);
  });

  it('allows each folder only to the people who manage that content', async () => {
    const secretary = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const mediaHead = await createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
    const app = await startTestApp(database);

    const secretaryToGallery = await request(app)
      .post('/api/uploads?folder=gallery')
      .set('Authorization', secretary.authorization)
      .set('Content-Type', 'image/webp')
      .send(TINY_WEBP);
    const mediaHeadToReceipts = await request(app)
      .post('/api/uploads?folder=receipts')
      .set('Authorization', mediaHead.authorization)
      .set('Content-Type', 'image/webp')
      .send(TINY_WEBP);
    const signedOut = await request(app)
      .post('/api/uploads?folder=gallery')
      .set('Content-Type', 'image/webp')
      .send(TINY_WEBP);

    expect(secretaryToGallery.status).toBe(403);
    expect(mediaHeadToReceipts.status).toBe(403);
    expect(signedOut.status).toBe(401);
  });
});
