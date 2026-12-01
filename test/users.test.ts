import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditAction, StaffRole } from '../src/generated/prisma/enums.js';
import {
  createRecordingLinkSender,
  createSignedInStaff,
  createTestDatabase,
  readErrorResponse,
  resetDatabase,
  startTestApp,
} from './helpers.js';

const database = createTestDatabase();

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('POST /api/users', () => {
  it('lets the System Admin create an account, sends a link and records it in the audit log', async () => {
    const links = createRecordingLinkSender();
    const { authorization } = await createSignedInStaff(database, {
      role: StaffRole.SYSTEM_ADMIN,
    });
    const app = await startTestApp(database, { passwordSetupLinkSender: links.sender });

    const response = await request(app)
      .post('/api/users')
      .set('Authorization', authorization)
      .send({ fullName: 'Ama Owusu', email: 'Ama@Example.com', role: 'SECRETARY' });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      email: 'ama@example.com',
      role: 'SECRETARY',
      active: true,
      lastSignInAt: null,
    });
    expect(links.deliveries).toHaveLength(1);
    const created = await database.user.findUniqueOrThrow({ where: { email: 'ama@example.com' } });
    expect(created.passwordHash).toBeNull();
    const auditEntries = await database.auditLogEntry.count({
      where: { action: AuditAction.USER_CREATED, entityId: created.id },
    });
    expect(auditEntries).toBe(1);
  });

  it('refuses a second account with the same email', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const app = await startTestApp(database);
    const newUser = { fullName: 'Ama Owusu', email: 'ama@example.com', role: 'SECRETARY' };
    await request(app).post('/api/users').set('Authorization', authorization).send(newUser);

    const response = await request(app)
      .post('/api/users')
      .set('Authorization', authorization)
      .send({ ...newUser, email: 'AMA@example.com' });

    expect(response.status).toBe(409);
  });

  it('is refused to the Secretary: only the Pastor and System Admin create accounts', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/users')
      .set('Authorization', authorization)
      .send({ fullName: 'Ama Owusu', email: 'ama@example.com', role: 'PASTOR' });

    expect(response.status).toBe(403);
  });
});

describe('PATCH /api/users/:id', () => {
  it('deactivating an account signs that person out straight away', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const treasurer = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database);

    const response = await request(app)
      .patch(`/api/users/${treasurer.user.id}`)
      .set('Authorization', authorization)
      .send({ active: false });
    const treasurerNextRequest = await request(app)
      .get('/api/auth/me')
      .set('Authorization', treasurer.authorization);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ active: false });
    expect(treasurerNextRequest.status).toBe(401);
  });

  it('does not let people deactivate themselves', async () => {
    const { user, authorization } = await createSignedInStaff(database, {
      role: StaffRole.SYSTEM_ADMIN,
    });
    const app = await startTestApp(database);

    const response = await request(app)
      .patch(`/api/users/${user.id}`)
      .set('Authorization', authorization)
      .send({ active: false });

    expect(response.status).toBe(403);
    expect(readErrorResponse(response.body).message).toContain('your own');
  });
});
