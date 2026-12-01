import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Gender, StaffRole } from '../src/generated/prisma/enums.js';
import { createSignedInStaff, createTestDatabase, resetDatabase, startTestApp } from './helpers.js';

const database = createTestDatabase();

function createMember(fullName: string) {
  return database.member.create({
    data: { fullName, gender: Gender.MALE, dateJoined: new Date('2024-01-07T00:00:00Z') },
  });
}

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('PUT /api/departments/:id', () => {
  it('only accepts a leader who is a member of that department', async () => {
    const choir = await database.department.create({ data: { name: 'Choir' } });
    const singer = await createMember('Kwesi Singer');
    const outsider = await createMember('Yaw Outsider');
    await database.memberDepartment.create({
      data: { memberId: singer.id, departmentId: choir.id },
    });
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);
    const form = { name: 'Choir', description: 'Leads worship.', active: true };

    const refused = await request(app)
      .put(`/api/departments/${choir.id}`)
      .set('Authorization', authorization)
      .send({ ...form, leaderMemberId: outsider.id });
    const accepted = await request(app)
      .put(`/api/departments/${choir.id}`)
      .set('Authorization', authorization)
      .send({ ...form, leaderMemberId: singer.id });

    expect(refused.status).toBe(400);
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ leaderName: 'Kwesi Singer', memberCount: 1 });
  });
});

describe('GET /api/departments', () => {
  it('shows a Department Leader only the departments they lead', async () => {
    const leader = await createMember('Esi Leader');
    await database.department.create({ data: { name: 'Choir', leaderMemberId: leader.id } });
    await database.department.create({ data: { name: 'Ushering' } });
    const ledByThem = await createSignedInStaff(database, {
      role: StaffRole.DEPARTMENT_LEADER,
      memberId: leader.id,
    });
    const notLinked = await createSignedInStaff(database, { role: StaffRole.DEPARTMENT_LEADER });
    const secretary = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const leaderView = await request(app)
      .get('/api/departments')
      .set('Authorization', ledByThem.authorization);
    const unlinkedView = await request(app)
      .get('/api/departments')
      .set('Authorization', notLinked.authorization);
    const secretaryView = await request(app)
      .get('/api/departments')
      .set('Authorization', secretary.authorization);

    expect(leaderView.body).toEqual([expect.objectContaining({ name: 'Choir' })]);
    expect(unlinkedView.body).toEqual([]);
    expect(secretaryView.body).toHaveLength(2);
  });
});
