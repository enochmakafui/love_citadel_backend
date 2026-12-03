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
  TEST_FRONTEND_URL,
} from './helpers.js';

const database = createTestDatabase();

const person = { name: 'Abena Mensah', phone: '024 123 4567', firstTimeVisitor: true };

const sessionSchema = z.object({
  id: z.uuid(),
  serviceName: z.string(),
  isOpen: z.boolean(),
  total: z.number(),
  firstTimeVisitors: z.number(),
});

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

async function openCheckIn(currentTime?: () => Date) {
  const secretary = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
  const app = await startTestApp(database, currentTime === undefined ? {} : { currentTime });
  const response = await request(app)
    .post('/api/check-in-sessions')
    .set('Authorization', secretary.authorization)
    .send({ serviceName: 'Sunday Service' });
  return { app, secretary, response };
}

describe('opening a check-in', () => {
  it('gives the address for the printed QR code and records it in the audit log', async () => {
    const { response } = await openCheckIn();

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      serviceName: 'Sunday Service',
      isOpen: true,
      total: 0,
      checkInUrl: `${TEST_FRONTEND_URL}/check-in`,
    });
    expect(
      await database.auditLogEntry.count({ where: { action: AuditAction.CHECK_IN_OPENED } }),
    ).toBe(1);
  });

  it('allows only one open check-in at a time', async () => {
    const { app, secretary } = await openCheckIn();

    const response = await request(app)
      .post('/api/check-in-sessions')
      .set('Authorization', secretary.authorization)
      .send({ serviceName: 'Evening Service' });

    expect(response.status).toBe(409);
  });

  it.each([StaffRole.PASTOR, StaffRole.TREASURER, StaffRole.MEDIA_HEAD])(
    'is refused to the %s',
    async (role) => {
      const { authorization } = await createSignedInStaff(database, { role });
      const app = await startTestApp(database);

      const response = await request(app)
        .post('/api/check-in-sessions')
        .set('Authorization', authorization)
        .send({ serviceName: 'Sunday Service' });

      expect(response.status).toBe(403);
    },
  );
});

describe('GET /api/check-in-qr', () => {
  it('gives the Secretary a printable QR code as SVG', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const response = await request(app).get('/api/check-in-qr').set('Authorization', authorization);

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('image/svg+xml');
  });

  it('is refused to the Treasurer', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database);

    const response = await request(app).get('/api/check-in-qr').set('Authorization', authorization);

    expect(response.status).toBe(403);
  });
});

describe('checking in after scanning', () => {
  it('says whether check-in is open', async () => {
    const app = await startTestApp(database);
    const closed = await request(app).get('/api/public/check-in');
    const { app: openApp } = await openCheckIn();
    const open = await request(openApp).get('/api/public/check-in');

    expect(closed.body).toMatchObject({ open: false });
    expect(open.body).toMatchObject({ open: true, serviceName: 'Sunday Service' });
  });

  it('records a person once, with the phone in international form', async () => {
    const { app } = await openCheckIn();

    const first = await request(app).post('/api/public/check-in').send(person);
    const again = await request(app)
      .post('/api/public/check-in')
      .send({ ...person, phone: '+233 24 123 4567' });

    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    const saved = await database.checkIn.findMany();
    expect(saved).toHaveLength(1);
    expect(saved[0]?.phone).toBe('+233241234567');
  });

  it('refuses when no check-in is open', async () => {
    const app = await startTestApp(database);

    const response = await request(app).post('/api/public/check-in').send(person);

    expect(response.status).toBe(409);
    expect(readErrorResponse(response.body).message).toContain('not open');
  });

  it('refuses once the time is up', async () => {
    let now = new Date();
    const { app } = await openCheckIn(() => now);
    now = new Date(now.getTime() + 5 * 60 * 60 * 1000);

    const response = await request(app).post('/api/public/check-in').send(person);

    expect(response.status).toBe(409);
  });

  it.each([
    ['a bad phone number', { ...person, phone: '12' }],
    ['no name', { ...person, name: '' }],
  ])('refuses %s', async (_name, body) => {
    const { app } = await openCheckIn();

    const response = await request(app).post('/api/public/check-in').send(body);

    expect(response.status).toBe(400);
  });

  it('is rate-limited', async () => {
    const app = await startTestApp(database, {
      checkInRateLimit: { limit: 1, windowMilliseconds: 60_000 },
    });
    await request(app).post('/api/public/check-in').send(person);

    const response = await request(app).post('/api/public/check-in').send(person);

    expect(response.status).toBe(429);
  });
});

describe('the Secretary following a check-in', () => {
  it('sees totals and names, then closes it', async () => {
    const { app, secretary, response: opened } = await openCheckIn();
    const { id } = sessionSchema.parse(opened.body);
    await request(app).post('/api/public/check-in').send(person);
    await request(app)
      .post('/api/public/check-in')
      .send({ name: 'Kofi Asante', phone: '020 111 2222', firstTimeVisitor: false });

    const names = await request(app)
      .get(`/api/check-in-sessions/${id}/check-ins`)
      .set('Authorization', secretary.authorization);
    const closed = await request(app)
      .put(`/api/check-in-sessions/${id}/close`)
      .set('Authorization', secretary.authorization);
    const late = await request(app)
      .post('/api/public/check-in')
      .send({ ...person, phone: '055 000 1111' });

    expect(names.status).toBe(200);
    expect(names.body).toMatchObject({ totalElements: 2 });
    expect(sessionSchema.parse(closed.body)).toMatchObject({
      isOpen: false,
      total: 2,
      firstTimeVisitors: 1,
    });
    expect(late.status).toBe(409);
  });

  it('keeps the names from other roles and from the public', async () => {
    const { app, response: opened } = await openCheckIn();
    const { id } = sessionSchema.parse(opened.body);
    const treasurer = await createSignedInStaff(database, { role: StaffRole.TREASURER });

    const asTreasurer = await request(app)
      .get(`/api/check-in-sessions/${id}/check-ins`)
      .set('Authorization', treasurer.authorization);
    const asPublic = await request(app).get(`/api/check-in-sessions/${id}/check-ins`);

    expect(asTreasurer.status).toBe(403);
    expect(asPublic.status).toBe(401);
  });
});
