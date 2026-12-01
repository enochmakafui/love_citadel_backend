import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { StaffRole } from '../src/generated/prisma/enums.js';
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
