import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditAction, StaffRole } from '../src/generated/prisma/enums.js';
import {
  createSignedInStaff,
  createTestDatabase,
  readErrorResponse,
  resetDatabase,
  startTestApp,
  TEST_PASSWORD,
} from './helpers.js';

const database = createTestDatabase();

const newUser = {
  fullName: 'Ama Owusu',
  email: 'ama@example.com',
  role: 'SECRETARY',
  password: 'first-password-1',
};

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('POST /api/users', () => {
  it('lets the System Admin create an account with a password and records it without the password', async () => {
    const { authorization } = await createSignedInStaff(database, {
      role: StaffRole.SYSTEM_ADMIN,
    });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/users')
      .set('Authorization', authorization)
      .send({ ...newUser, email: 'Ama@Example.com' });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      email: 'ama@example.com',
      role: 'SECRETARY',
      active: true,
      lastSignInAt: null,
    });
    expect(JSON.stringify(response.body)).not.toContain(newUser.password);
    const created = await database.user.findUniqueOrThrow({ where: { email: 'ama@example.com' } });
    expect(created.passwordHash).not.toBeNull();
    expect(created.mustChangePassword).toBe(true);
    const auditEntries = await database.auditLogEntry.findMany({
      where: { action: AuditAction.USER_CREATED, entityId: created.id },
    });
    expect(auditEntries).toHaveLength(1);
    expect(JSON.stringify(auditEntries)).not.toContain(newUser.password);

    const signIn = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ama@example.com', password: newUser.password });
    expect(signIn.status).toBe(200);
  });

  it.each([
    ['no password', undefined],
    ['a password that is too short', 'short'],
  ])('refuses %s and names the password field', async (_name, password) => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/users')
      .set('Authorization', authorization)
      .send({ ...newUser, password });

    expect(response.status).toBe(400);
    expect(readErrorResponse(response.body).details?.issues.map((issue) => issue.path)).toContain(
      'password',
    );
  });

  it('refuses a second account with the same email', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const app = await startTestApp(database);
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
      .send({ ...newUser, role: 'PASTOR' });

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

describe('PUT /api/users/:id/password', () => {
  it('sets a new password, signs that person out everywhere and makes them change it', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SYSTEM_ADMIN });
    const treasurer = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database);

    const response = await request(app)
      .put(`/api/users/${treasurer.user.id}/password`)
      .set('Authorization', authorization)
      .send({ password: 'brand-new-password' });
    const oldSession = await request(app)
      .get('/api/auth/me')
      .set('Authorization', treasurer.authorization);
    const oldPassword = await request(app)
      .post('/api/auth/login')
      .send({ email: treasurer.user.email, password: TEST_PASSWORD });
    const newPassword = await request(app)
      .post('/api/auth/login')
      .send({ email: treasurer.user.email, password: 'brand-new-password' });

    expect(response.status).toBe(204);
    expect(oldSession.status).toBe(401);
    expect(oldPassword.status).toBe(401);
    expect(newPassword.status).toBe(200);
    expect(newPassword.body).toMatchObject({ user: { mustChangePassword: true } });
    const auditEntries = await database.auditLogEntry.findMany({
      where: { action: AuditAction.PASSWORD_RESET_BY_ADMIN, entityId: treasurer.user.id },
    });
    expect(auditEntries).toHaveLength(1);
    expect(JSON.stringify(auditEntries)).not.toContain('brand-new-password');
  });

  it('does not let admins reset their own password here', async () => {
    const { user, authorization } = await createSignedInStaff(database, {
      role: StaffRole.SYSTEM_ADMIN,
    });
    const app = await startTestApp(database);

    const response = await request(app)
      .put(`/api/users/${user.id}/password`)
      .set('Authorization', authorization)
      .send({ password: 'brand-new-password' });

    expect(response.status).toBe(403);
  });

  it.each([StaffRole.TREASURER, StaffRole.MEDIA_HEAD])('is refused to the %s', async (role) => {
    const { authorization } = await createSignedInStaff(database, { role });
    const target = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const response = await request(app)
      .put(`/api/users/${target.user.id}/password`)
      .set('Authorization', authorization)
      .send({ password: 'brand-new-password' });

    expect(response.status).toBe(403);
  });
});
