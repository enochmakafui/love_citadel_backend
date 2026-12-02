import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditAction, StaffRole } from '../src/generated/prisma/enums.js';
import {
  generatePasswordSetupToken,
  hashPasswordSetupToken,
  PASSWORD_SETUP_LIFETIME_MILLISECONDS,
} from '../src/modules/auth/password-setup.js';
import {
  createSignedInStaff,
  createStaffUser,
  createTestDatabase,
  readErrorResponse,
  resetDatabase,
  startTestApp,
  TEST_PASSWORD,
} from './helpers.js';

const database = createTestDatabase();

const sessionSchema = z.object({
  accessToken: z.string(),
  user: z.object({
    id: z.uuid(),
    fullName: z.string(),
    email: z.string(),
    role: z.enum(StaffRole),
    extraPermissions: z.array(z.string()),
    mustChangePassword: z.boolean(),
  }),
});

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('POST /api/auth/login', () => {
  it('signs in with the right password and returns the session the frontend keeps', async () => {
    const secretary = await createStaffUser(database, {
      role: StaffRole.SECRETARY,
      email: 'secretary@example.com',
    });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: '  Secretary@Example.com ', password: TEST_PASSWORD });

    expect(response.status).toBe(200);
    const session = sessionSchema.parse(response.body);
    expect(session.user).toMatchObject({ id: secretary.id, role: 'SECRETARY' });
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${session.accessToken}`);
    expect(me.status).toBe(200);
  });

  it('gives the same answer for a wrong password, an unknown email and a deactivated account', async () => {
    await createStaffUser(database, { role: StaffRole.PASTOR, email: 'pastor@example.com' });
    const deactivated = await createStaffUser(database, {
      role: StaffRole.TREASURER,
      email: 'old@example.com',
    });
    await database.user.update({ where: { id: deactivated.id }, data: { isActive: false } });
    const app = await startTestApp(database);

    const attempts = [
      { email: 'pastor@example.com', password: 'not-the-password' },
      { email: 'nobody@example.com', password: TEST_PASSWORD },
      { email: 'old@example.com', password: TEST_PASSWORD },
    ];
    for (const attempt of attempts) {
      const response = await request(app).post('/api/auth/login').send(attempt);
      expect(response.status).toBe(401);
      expect(readErrorResponse(response.body).message).toBe(
        'The email or password is not correct.',
      );
    }
  });

  it('refuses sign-in attempts over the rate limit', async () => {
    const app = await startTestApp(database, {
      authRateLimits: {
        signIn: { limit: 2, windowMilliseconds: 60_000 },
        setPassword: { limit: 2, windowMilliseconds: 60_000 },
        changePassword: { limit: 2, windowMilliseconds: 60_000 },
        forgotPassword: { limit: 2, windowMilliseconds: 60_000 },
        refresh: { limit: 2, windowMilliseconds: 60_000 },
      },
    });
    const attempt = { email: 'nobody@example.com', password: 'wrong' };
    await request(app).post('/api/auth/login').send(attempt);
    await request(app).post('/api/auth/login').send(attempt);

    const response = await request(app).post('/api/auth/login').send(attempt);

    expect(response.status).toBe(429);
  });
});

describe('POST /api/auth/logout', () => {
  it('ends the session at once, even though the token has not expired', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const logout = await request(app).post('/api/auth/logout').set('Authorization', authorization);
    const afterwards = await request(app).get('/api/auth/me').set('Authorization', authorization);

    expect(logout.status).toBe(204);
    expect(afterwards.status).toBe(401);
  });
});

/** The `lc_refresh=...` pair from a response's Set-Cookie header, ready to send back. */
function refreshCookieFrom(response: request.Response): string {
  const setCookie = z.array(z.string()).parse(response.headers['set-cookie']);
  const cookie = setCookie.find((header) => header.startsWith('lc_refresh='));
  if (cookie === undefined) {
    throw new Error('The response did not set the refresh cookie');
  }
  return cookie.split(';')[0] ?? '';
}

async function signIn(app: Parameters<typeof request>[0], email: string) {
  const response = await request(app)
    .post('/api/auth/login')
    .send({ email, password: TEST_PASSWORD });
  expect(response.status).toBe(200);
  return response;
}

describe('POST /api/auth/refresh', () => {
  it('sets an httpOnly, SameSite=Strict cookie limited to the auth routes at sign-in', async () => {
    await createStaffUser(database, { role: StaffRole.PASTOR, email: 'pastor@example.com' });
    const app = await startTestApp(database);

    const response = await signIn(app, 'pastor@example.com');

    const setCookie = z.array(z.string()).parse(response.headers['set-cookie']).join(';');
    expect(setCookie).toContain('lc_refresh=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/api/auth');
  });

  it('gives a reloaded page a new working token, and the old cookie stops working', async () => {
    const pastor = await createStaffUser(database, {
      role: StaffRole.PASTOR,
      email: 'pastor@example.com',
    });
    const app = await startTestApp(database);
    const firstCookie = refreshCookieFrom(await signIn(app, 'pastor@example.com'));

    const refreshed = await request(app).post('/api/auth/refresh').set('Cookie', firstCookie);

    expect(refreshed.status).toBe(200);
    const session = sessionSchema.parse(refreshed.body);
    expect(session.user.id).toBe(pastor.id);
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${session.accessToken}`);
    expect(me.status).toBe(200);
    const replay = await request(app).post('/api/auth/refresh').set('Cookie', firstCookie);
    expect(replay.status).toBe(401);
    const nextCookie = refreshCookieFrom(refreshed);
    const again = await request(app).post('/api/auth/refresh').set('Cookie', nextCookie);
    expect(again.status).toBe(200);
  });

  it('refuses without a cookie, after sign-out, and for a deactivated account', async () => {
    const secretary = await createStaffUser(database, {
      role: StaffRole.SECRETARY,
      email: 'secretary@example.com',
    });
    const app = await startTestApp(database);

    const withoutCookie = await request(app).post('/api/auth/refresh');
    expect(withoutCookie.status).toBe(401);
    expect(readErrorResponse(withoutCookie.body).code).toBe('unauthenticated');

    const signedIn = await signIn(app, 'secretary@example.com');
    const cookie = refreshCookieFrom(signedIn);
    const { accessToken } = sessionSchema.parse(signedIn.body);
    await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${accessToken}`);
    const afterSignOut = await request(app).post('/api/auth/refresh').set('Cookie', cookie);
    expect(afterSignOut.status).toBe(401);

    const secondCookie = refreshCookieFrom(await signIn(app, 'secretary@example.com'));
    await database.user.update({ where: { id: secretary.id }, data: { isActive: false } });
    const deactivated = await request(app).post('/api/auth/refresh').set('Cookie', secondCookie);
    expect(deactivated.status).toBe(401);
  });

  it('never extends the session past its original working day', async () => {
    await createStaffUser(database, { role: StaffRole.PASTOR, email: 'pastor@example.com' });
    let now = new Date('2026-11-30T08:00:00Z');
    const app = await startTestApp(database, { currentTime: () => now });
    const cookie = refreshCookieFrom(await signIn(app, 'pastor@example.com'));

    now = new Date('2026-11-30T16:00:01Z');
    const response = await request(app).post('/api/auth/refresh').set('Cookie', cookie);

    expect(response.status).toBe(401);
  });
});

describe('protected routes', () => {
  it('answers 401 without a token and 403 when the role lacks the permission', async () => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database);

    const signedOut = await request(app).get('/api/members');
    const treasurer = await request(app).get('/api/members').set('Authorization', authorization);

    expect(signedOut.status).toBe(401);
    expect(treasurer.status).toBe(403);
  });

  it('uses the role from the database, so a role change applies to the next request', async () => {
    const { user, authorization } = await createSignedInStaff(database, {
      role: StaffRole.SECRETARY,
    });
    const app = await startTestApp(database);
    await database.user.update({ where: { id: user.id }, data: { role: StaffRole.MEDIA_HEAD } });

    const response = await request(app).get('/api/members').set('Authorization', authorization);

    expect(response.status).toBe(403);
  });
});

describe('POST /api/auth/set-password', () => {
  it('lets a new staff member choose a password once, then sign in with it', async () => {
    // The first System Admin from `npm run db:seed` gets a link like this.
    const kofi = await database.user.create({
      data: { fullName: 'Kofi Asante', email: 'kofi@example.com', role: StaffRole.TREASURER },
    });
    const token = generatePasswordSetupToken();
    await database.passwordSetupToken.create({
      data: {
        userId: kofi.id,
        tokenHash: hashPasswordSetupToken(token),
        expiresAt: new Date(Date.now() + PASSWORD_SETUP_LIFETIME_MILLISECONDS),
      },
    });
    const app = await startTestApp(database);

    const setPassword = await request(app)
      .post('/api/auth/set-password')
      .send({ token, password: 'kofi-chooses-this' });
    const reused = await request(app)
      .post('/api/auth/set-password')
      .send({ token, password: 'another-password' });
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'kofi@example.com', password: 'kofi-chooses-this' });

    expect(setPassword.status).toBe(204);
    expect(reused.status).toBe(400);
    expect(login.status).toBe(200);
  });

  it('refuses a password that is too short', async () => {
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/auth/set-password')
      .send({ token: 'anything', password: 'short' });

    expect(response.status).toBe(400);
    expect(readErrorResponse(response.body).message).toContain('at least 10 characters');
  });
});

describe('POST /api/auth/change-password', () => {
  it('lets someone who owes a new password reach only change-password, me and logout', async () => {
    const { user, authorization } = await createSignedInStaff(database, {
      role: StaffRole.SECRETARY,
    });
    await database.user.update({ where: { id: user.id }, data: { mustChangePassword: true } });
    const app = await startTestApp(database);

    const members = await request(app).get('/api/members').set('Authorization', authorization);
    const me = await request(app).get('/api/auth/me').set('Authorization', authorization);
    const change = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', authorization)
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'my-own-new-password' });
    const membersAfter = await request(app).get('/api/members').set('Authorization', authorization);

    expect(members.status).toBe(403);
    expect(readErrorResponse(members.body).message).toBe(
      'Choose a new password before you continue.',
    );
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ mustChangePassword: true });
    expect(change.status).toBe(204);
    expect(membersAfter.status).toBe(200);
    const updated = await database.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(updated.mustChangePassword).toBe(false);
    const auditEntries = await database.auditLogEntry.count({
      where: { action: AuditAction.PASSWORD_SET, entityId: user.id },
    });
    expect(auditEntries).toBe(1);
  });

  it('signs out the other sessions and keeps the current one', async () => {
    const { user, authorization } = await createSignedInStaff(database, {
      role: StaffRole.SECRETARY,
    });
    const other = await database.session.create({
      data: { userId: user.id, expiresAt: new Date(Date.now() + 60_000) },
    });
    const app = await startTestApp(database);

    await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', authorization)
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'my-own-new-password' });

    const otherSession = await database.session.findUniqueOrThrow({ where: { id: other.id } });
    expect(otherSession.revokedAt).not.toBeNull();
    const stillSignedIn = await request(app)
      .get('/api/auth/me')
      .set('Authorization', authorization);
    expect(stillSignedIn.status).toBe(200);
  });

  it.each([
    [
      'a wrong current password',
      'wrong-password-1',
      'my-own-new-password',
      'The current password is not correct.',
    ],
    ['a new password that is too short', TEST_PASSWORD, 'short', 'at least'],
    ['the same password again', TEST_PASSWORD, TEST_PASSWORD, 'different'],
  ])('refuses %s', async (_name, currentPassword, newPassword, message) => {
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', authorization)
      .send({ currentPassword, newPassword });

    expect(response.status).toBe(400);
    const error = readErrorResponse(response.body);
    const text = [error.message, ...(error.details?.issues.map((issue) => issue.message) ?? [])];
    expect(text.join(' ')).toContain(message);
  });
});

describe('POST /api/auth/forgot-password', () => {
  it('flags the account for an admin and gives the same answer for an unknown email', async () => {
    const staff = await createStaffUser(database, {
      role: StaffRole.TREASURER,
      email: 'treasurer@example.com',
    });
    const app = await startTestApp(database);

    const known = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: ' Treasurer@Example.com ' });
    const unknown = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'nobody@example.com' });

    expect(known.status).toBe(204);
    expect(unknown.status).toBe(204);
    expect(known.body).toEqual(unknown.body);
    const flagged = await database.user.findUniqueOrThrow({ where: { id: staff.id } });
    expect(flagged.passwordResetRequestedAt).not.toBeNull();
    expect(
      await database.auditLogEntry.count({
        where: { action: AuditAction.PASSWORD_RESET_REQUESTED, entityId: staff.id },
      }),
    ).toBe(1);
  });

  it('does not flag a deactivated account', async () => {
    const staff = await createStaffUser(database, { role: StaffRole.TREASURER });
    await database.user.update({ where: { id: staff.id }, data: { isActive: false } });
    const app = await startTestApp(database);

    const response = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: staff.email });

    expect(response.status).toBe(204);
    const unchanged = await database.user.findUniqueOrThrow({ where: { id: staff.id } });
    expect(unchanged.passwordResetRequestedAt).toBeNull();
  });

  it('is rate-limited', async () => {
    const app = await startTestApp(database, {
      authRateLimits: {
        signIn: { limit: 10, windowMilliseconds: 60_000 },
        setPassword: { limit: 10, windowMilliseconds: 60_000 },
        changePassword: { limit: 10, windowMilliseconds: 60_000 },
        forgotPassword: { limit: 2, windowMilliseconds: 60_000 },
        refresh: { limit: 10, windowMilliseconds: 60_000 },
      },
    });
    const attempt = { email: 'nobody@example.com' };
    await request(app).post('/api/auth/forgot-password').send(attempt);
    await request(app).post('/api/auth/forgot-password').send(attempt);

    const response = await request(app).post('/api/auth/forgot-password').send(attempt);

    expect(response.status).toBe(429);
  });

  it('shows in the Users list until an admin resets the password', async () => {
    const admin = await createSignedInStaff(database, { role: StaffRole.SYSTEM_ADMIN });
    const treasurer = await createStaffUser(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database);
    await request(app).post('/api/auth/forgot-password').send({ email: treasurer.email });

    const before = await request(app).get('/api/users').set('Authorization', admin.authorization);
    await request(app)
      .put(`/api/users/${treasurer.id}/password`)
      .set('Authorization', admin.authorization)
      .send({ password: 'brand-new-password' });
    const after = await request(app).get('/api/users').set('Authorization', admin.authorization);

    const requestedAt = (body: unknown) =>
      z
        .array(z.object({ id: z.string(), passwordResetRequestedAt: z.string().nullable() }))
        .parse(body)
        .find((user) => user.id === treasurer.id)?.passwordResetRequestedAt;
    expect(requestedAt(before.body)).not.toBeNull();
    expect(requestedAt(after.body)).toBeNull();
  });
});
