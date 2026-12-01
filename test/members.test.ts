import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { StaffRole } from '../src/generated/prisma/enums.js';
import {
  buildMemberInput,
  createSignedInStaff,
  createTestDatabase,
  readErrorResponse,
  resetDatabase,
  startTestApp,
} from './helpers.js';

const database = createTestDatabase();

const memberSchema = z.object({
  id: z.uuid(),
  fullName: z.string(),
  phone: z.string().nullable(),
  category: z.string(),
  departments: z.array(z.object({ id: z.uuid(), name: z.string() })),
});

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('POST /api/members', () => {
  it('registers a member with a +233 phone number and their departments', async () => {
    const choir = await database.department.create({ data: { name: 'Choir' } });
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/members')
      .set('Authorization', authorization)
      .send(buildMemberInput({ departmentIds: [choir.id] }));

    expect(response.status).toBe(201);
    const member = memberSchema.parse(response.body);
    expect(member.phone).toBe('+233241234567');
    expect(member.departments).toEqual([{ id: choir.id, name: 'Choir' }]);
  });

  it('names the field when a phone number is not valid', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/members')
      .set('Authorization', authorization)
      .send(buildMemberInput({ phone: '12' }));

    expect(response.status).toBe(400);
    expect(readErrorResponse(response.body).message).toMatch(/^phone: /);
  });

  it('is refused to the Pastor, who may view members but not change them', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/members')
      .set('Authorization', authorization)
      .send(buildMemberInput());

    expect(response.status).toBe(403);
  });
});

describe('GET /api/members', () => {
  it('returns a Spring-style page, searchable by name', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);
    for (const fullName of ['Abena Mensah', 'Kwame Boateng', 'Akosua Mensah']) {
      await request(app)
        .post('/api/members')
        .set('Authorization', authorization)
        .send(buildMemberInput({ fullName }));
    }

    const response = await request(app)
      .get('/api/members?search=mensah&page=0&size=1')
      .set('Authorization', authorization);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ totalElements: 2, totalPages: 2, number: 0, size: 1 });
  });
});

describe('PUT /api/members/:id and its history', () => {
  it('keeps one history entry per changed field, with who changed it', async () => {
    const { authorization } = await createSignedInStaff(database, {
      role: StaffRole.SECRETARY,
      fullName: 'Grace Secretary',
    });
    const app = await startTestApp(database);
    const created = memberSchema.parse(
      (
        await request(app)
          .post('/api/members')
          .set('Authorization', authorization)
          .send(buildMemberInput({ category: 'NEW_CONVERT' }))
      ).body,
    );

    const update = await request(app)
      .put(`/api/members/${created.id}`)
      .set('Authorization', authorization)
      .send(buildMemberInput({ category: 'FULL_MEMBER', occupation: 'Nurse' }));
    const history = await request(app)
      .get(`/api/members/${created.id}/history`)
      .set('Authorization', authorization);

    expect(update.status).toBe(200);
    expect(history.status).toBe(200);
    expect(history.body).toHaveLength(2);
    expect(history.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'Membership category',
          oldValue: 'NEW_CONVERT',
          newValue: 'FULL_MEMBER',
          changedBy: 'Grace Secretary',
        }),
        expect.objectContaining({ field: 'Occupation', oldValue: 'Teacher', newValue: 'Nurse' }),
      ]),
    );
  });
});
