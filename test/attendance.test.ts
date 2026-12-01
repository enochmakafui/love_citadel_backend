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
} from './helpers.js';

const database = createTestDatabase();
const NOW = new Date('2026-11-29T12:00:00Z');

const sundayService = {
  serviceName: 'Sunday Worship Service',
  date: '2026-11-29',
  total: 180,
  firstTimeVisitors: 12,
  notes: null,
};

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('POST /api/attendance', () => {
  it('records one head count per service and date, and refuses a second (409)', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database, { currentTime: () => NOW });

    const first = await request(app)
      .post('/api/attendance')
      .set('Authorization', authorization)
      .send(sundayService);
    const second = await request(app)
      .post('/api/attendance')
      .set('Authorization', authorization)
      .send({ ...sundayService, total: 200 });

    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ total: 180, firstTimeVisitors: 12, corrected: false });
    expect(second.status).toBe(409);
  });

  it('refuses more first-time visitors than the total, since they are part of it', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database, { currentTime: () => NOW });

    const response = await request(app)
      .post('/api/attendance')
      .set('Authorization', authorization)
      .send({ ...sundayService, total: 10, firstTimeVisitors: 11 });

    expect(response.status).toBe(400);
    expect(readErrorResponse(response.body).message).toContain('part of the total');
  });

  it('refuses a date in the future in Ghana', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database, { currentTime: () => NOW });

    const response = await request(app)
      .post('/api/attendance')
      .set('Authorization', authorization)
      .send({ ...sundayService, date: '2026-11-30' });

    expect(response.status).toBe(400);
  });
});

describe('PUT /api/attendance/:id', () => {
  it('saves a correction with its reason and keeps the figures it replaced', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database, { currentTime: () => NOW });
    const created = await request(app)
      .post('/api/attendance')
      .set('Authorization', authorization)
      .send(sundayService);
    const recordId = z.object({ id: z.uuid() }).parse(created.body).id;

    const response = await request(app)
      .put(`/api/attendance/${recordId}`)
      .set('Authorization', authorization)
      .send({ ...sundayService, total: 185, reason: 'Late count from the overflow room' });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ total: 185, corrected: true });
    const correction = await database.attendanceCorrection.findFirstOrThrow({
      where: { attendanceRecordId: recordId },
    });
    expect(correction.reason).toBe('Late count from the overflow room');
    expect(correction.previousFigures).toMatchObject({ total: 180 });
  });
});
