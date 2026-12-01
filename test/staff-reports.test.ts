import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditAction, StaffRole } from '../src/generated/prisma/enums.js';
import { createSignedInStaff, createTestDatabase, resetDatabase, startTestApp } from './helpers.js';

const database = createTestDatabase();
const NOW = new Date('2026-11-30T12:00:00Z');

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('prayer requests', () => {
  it('lets only the Pastor read them, and marking read logs no prayer text', async () => {
    const pastor = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const secretary = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database, { currentTime: () => NOW });
    await request(app).post('/api/public/prayer-requests').send({
      name: 'Kofi',
      contact: null,
      request: 'Pray for my mother in hospital',
      anonymous: false,
    });

    const secretaryList = await request(app)
      .get('/api/prayer-requests')
      .set('Authorization', secretary.authorization);
    const pastorList = await request(app)
      .get('/api/prayer-requests')
      .set('Authorization', pastor.authorization);

    expect(secretaryList.status).toBe(403);
    const page = z
      .object({
        content: z.array(z.object({ id: z.uuid(), request: z.string() })),
        unreadCount: z.number(),
      })
      .parse(pastorList.body);
    expect(page.unreadCount).toBe(1);
    const [prayer] = page.content;
    expect(prayer?.request).toBe('Pray for my mother in hospital');

    const marked = await request(app)
      .put(`/api/prayer-requests/${prayer?.id ?? ''}/read`)
      .set('Authorization', pastor.authorization);
    expect(marked.status).toBe(200);
    const entries = await database.auditLogEntry.findMany({
      where: { action: AuditAction.PRAYER_REQUEST_MARKED_READ },
    });
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries[0]?.details)).not.toContain('hospital');
  });
});

describe('reports', () => {
  it('summarises attendance per service without any per-member data', async () => {
    const { user, authorization } = await createSignedInStaff(database, {
      role: StaffRole.SECRETARY,
    });
    await database.attendanceRecord.createMany({
      data: [
        {
          serviceName: 'Sunday Worship Service',
          serviceDate: new Date('2026-11-22'),
          total: 200,
          firstTimeVisitors: 5,
          recordedById: user.id,
        },
        {
          serviceName: 'Sunday Worship Service',
          serviceDate: new Date('2026-11-29'),
          total: 240,
          firstTimeVisitors: 9,
          recordedById: user.id,
        },
        {
          serviceName: 'Midweek Bible Study',
          serviceDate: new Date('2026-11-25'),
          total: 60,
          firstTimeVisitors: 0,
          recordedById: user.id,
        },
      ],
    });
    const app = await startTestApp(database, { currentTime: () => NOW });

    const response = await request(app)
      .get('/api/reports/attendance?from=2026-11-01&to=2026-11-30')
      .set('Authorization', authorization);

    const report = z
      .object({
        totals: z.object({
          records: z.number(),
          averageAttendance: z.number(),
          firstTimeVisitors: z.number(),
        }),
        byService: z.array(
          z.object({
            serviceName: z.string(),
            averageAttendance: z.number(),
            highestAttendance: z.number(),
          }),
        ),
      })
      .parse(response.body);
    expect(report.totals).toEqual({ records: 3, averageAttendance: 167, firstTimeVisitors: 14 });
    expect(report.byService[0]).toMatchObject({
      serviceName: 'Sunday Worship Service',
      averageAttendance: 220,
      highestAttendance: 240,
    });
  });

  it('gives the Treasurer finance only, not attendance or member reports', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database);

    const attendance = await request(app)
      .get('/api/reports/attendance')
      .set('Authorization', authorization);
    const members = await request(app)
      .get('/api/reports/members')
      .set('Authorization', authorization);

    expect(attendance.status).toBe(403);
    expect(members.status).toBe(403);
  });

  it('is not open to the Media Head', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.MEDIA_HEAD });
    const app = await startTestApp(database);

    const response = await request(app)
      .get('/api/reports/members')
      .set('Authorization', authorization);

    expect(response.status).toBe(403);
  });
});

describe('member import', () => {
  const row = (fullName: string, phone: string | null) => ({
    fullName,
    gender: 'FEMALE',
    dateOfBirth: null,
    phone,
    email: null,
    address: null,
    occupation: null,
    maritalStatus: null,
    dateJoined: '2026-11-01',
    emergencyContactName: null,
    emergencyContactPhone: null,
    category: 'FULL_MEMBER',
    departmentIds: [],
  });

  it('previews duplicates and bad rows, then saves only the ready ones', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);
    await request(app)
      .post('/api/members')
      .set('Authorization', authorization)
      .send(row('Ama Owusu', '0241234567'));
    const rows = [
      row('Akosua Mensah', '0201112222'),
      row('Ama Owusu again', '+233241234567'),
      row('Akosua twin', '020 111 2222'),
      { ...row('X', null), gender: 'UNKNOWN' },
    ];
    const resultSchema = z.object({
      rows: z.array(
        z.object({ row: z.number(), status: z.string(), messages: z.array(z.string()) }),
      ),
      readyCount: z.number(),
      duplicateCount: z.number(),
      invalidCount: z.number(),
      createdCount: z.number(),
    });

    const preview = resultSchema.parse(
      (
        await request(app)
          .post('/api/members/import')
          .set('Authorization', authorization)
          .send({ rows, confirm: false })
      ).body,
    );
    expect(preview.rows.map((checked) => checked.status)).toEqual([
      'ready',
      'duplicate',
      'duplicate',
      'invalid',
    ]);
    expect(preview.createdCount).toBe(0);
    const messagesSchema = z.object({ rows: z.array(z.object({ messages: z.array(z.string()) })) });
    expect(messagesSchema.parse(preview).rows[3]?.messages).toEqual([
      'Full name: Must be at least 2 characters.',
      'Gender: write Male or Female.',
    ]);
    expect(await database.member.count()).toBe(1);

    const saved = resultSchema.parse(
      (
        await request(app)
          .post('/api/members/import')
          .set('Authorization', authorization)
          .send({ rows, confirm: true })
      ).body,
    );
    expect(saved.createdCount).toBe(1);
    expect(await database.member.count()).toBe(2);
  });

  it('is for the Secretary only', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/members/import')
      .set('Authorization', authorization)
      .send({ rows: [row('Someone', null)], confirm: true });

    expect(response.status).toBe(403);
  });
});
