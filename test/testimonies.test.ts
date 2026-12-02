import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditAction, StaffRole } from '../src/generated/prisma/enums.js';
import {
  createSignedInStaff,
  createTestDatabase,
  readErrorResponse,
  resetDatabase,
  startTestApp,
} from './helpers.js';

const database = createTestDatabase();

const staffPageSchema = z.object({
  content: z.array(
    z.object({
      id: z.uuid(),
      name: z.string().nullable(),
      contact: z.string().nullable(),
      message: z.string(),
      status: z.enum(['PENDING', 'PUBLISHED', 'HIDDEN']),
      reviewedBy: z.string().nullable(),
    }),
  ),
  pendingCount: z.number(),
});

const publicListSchema = z.array(
  z.object({ id: z.uuid(), name: z.string().nullable(), message: z.string() }),
);

const testimony = {
  name: 'Abena Mensah',
  contact: '024 123 4567',
  message: 'God healed my mother after we prayed together.',
  anonymous: false,
};

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('POST /api/public/testimonies', () => {
  it('saves a testimony as pending, and it is not public yet', async () => {
    const app = await startTestApp(database);

    const response = await request(app).post('/api/public/testimonies').send(testimony);
    const publicList = await request(app).get('/api/public/testimonies');

    expect(response.status).toBe(201);
    expect(await database.testimony.count({ where: { status: 'PENDING' } })).toBe(1);
    expect(publicList.status).toBe(200);
    expect(publicListSchema.parse(publicList.body)).toHaveLength(0);
  });

  it('keeps no name or contact for an anonymous testimony', async () => {
    const app = await startTestApp(database);

    await request(app)
      .post('/api/public/testimonies')
      .send({ ...testimony, anonymous: true });

    const saved = await database.testimony.findFirstOrThrow();
    expect(saved).toMatchObject({ name: null, contact: null, isAnonymous: true });
  });

  it('refuses a message that is too short', async () => {
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/public/testimonies')
      .send({ ...testimony, message: 'Thanks' });

    expect(response.status).toBe(400);
  });

  it('is rate-limited like the other public forms', async () => {
    const app = await startTestApp(database, {
      publicFormRateLimit: { limit: 2, windowMilliseconds: 60_000 },
    });
    await request(app).post('/api/public/testimonies').send(testimony);
    await request(app).post('/api/public/testimonies').send(testimony);

    const response = await request(app).post('/api/public/testimonies').send(testimony);

    expect(response.status).toBe(429);
  });
});

describe('the Secretary reviewing testimonies', () => {
  async function submitOne() {
    const app = await startTestApp(database);
    await request(app).post('/api/public/testimonies').send(testimony);
    return { app, saved: await database.testimony.findFirstOrThrow() };
  }

  it('lists pending testimonies with the contact and a pending count', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const { app } = await submitOne();

    const response = await request(app).get('/api/testimonies').set('Authorization', authorization);

    expect(response.status).toBe(200);
    const page = staffPageSchema.parse(response.body);
    expect(page.pendingCount).toBe(1);
    expect(page.content[0]).toMatchObject({ contact: '024 123 4567', status: 'PENDING' });
  });

  it('publishes one, which then shows on the public site without the contact', async () => {
    const { user, authorization } = await createSignedInStaff(database, {
      role: StaffRole.SECRETARY,
    });
    const { app, saved } = await submitOne();

    const published = await request(app)
      .put(`/api/testimonies/${saved.id}/publish`)
      .set('Authorization', authorization);
    const publicList = await request(app).get('/api/public/testimonies');

    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({ status: 'PUBLISHED', reviewedBy: user.fullName });
    const items = publicListSchema.parse(publicList.body);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: 'Abena Mensah', message: testimony.message });
    expect(JSON.stringify(publicList.body)).not.toContain('024 123 4567');
    const auditEntries = await database.auditLogEntry.findMany({
      where: { action: AuditAction.TESTIMONY_PUBLISHED, entityId: saved.id },
    });
    expect(auditEntries).toHaveLength(1);
    expect(JSON.stringify(auditEntries)).not.toContain(testimony.message);
  });

  it('can take a published testimony down again', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const { app, saved } = await submitOne();
    await request(app)
      .put(`/api/testimonies/${saved.id}/publish`)
      .set('Authorization', authorization);

    const hidden = await request(app)
      .put(`/api/testimonies/${saved.id}/hide`)
      .set('Authorization', authorization);
    const publicList = await request(app).get('/api/public/testimonies');

    expect(hidden.body).toMatchObject({ status: 'HIDDEN' });
    expect(publicListSchema.parse(publicList.body)).toHaveLength(0);
  });

  it('answers 404 for a testimony that does not exist', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const response = await request(app)
      .put('/api/testimonies/01a23724-cb10-7115-be1e-52d6ebe3a4f4/publish')
      .set('Authorization', authorization);

    expect(response.status).toBe(404);
    expect(readErrorResponse(response.body).code).toBe('not_found');
  });

  it.each([StaffRole.TREASURER, StaffRole.MEDIA_HEAD, StaffRole.SYSTEM_ADMIN])(
    'is refused to the %s',
    async (role) => {
      const { authorization } = await createSignedInStaff(database, { role });
      const { app, saved } = await submitOne();

      const list = await request(app).get('/api/testimonies').set('Authorization', authorization);
      const publish = await request(app)
        .put(`/api/testimonies/${saved.id}/publish`)
        .set('Authorization', authorization);

      expect(list.status).toBe(403);
      expect(publish.status).toBe(403);
    },
  );

  it('needs a signed-in person', async () => {
    const app = await startTestApp(database);

    const response = await request(app).get('/api/testimonies');

    expect(response.status).toBe(401);
  });
});
