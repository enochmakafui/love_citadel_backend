import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AuditAction } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { parseRequestInput } from '../../http/validation.js';
import type { Database } from '../../lib/database.js';
import {
  hashPassword,
  MAXIMUM_PASSWORD_LENGTH,
  MINIMUM_PASSWORD_LENGTH,
  spendPasswordCheckTime,
  verifyPassword,
} from '../../lib/password.js';
import { createRateLimiter, type RateLimit } from '../../lib/rate-limit.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getSessionExpiry, signAccessToken } from './access-token.js';
import { getAuthentication } from './authentication.js';
import { hashPasswordSetupToken } from './password-setup.js';
import {
  clearRefreshCookie,
  generateRefreshToken,
  hashRefreshToken,
  readRefreshCookie,
  setRefreshCookie,
} from './refresh-cookie.js';
import { toAuthUser } from './staff-user.js';

export type AuthRateLimits = {
  signIn: RateLimit;
  setPassword: RateLimit;
  changePassword: RateLimit;
  forgotPassword: RateLimit;
  refresh: RateLimit;
};

export const DEFAULT_AUTH_RATE_LIMITS: AuthRateLimits = {
  signIn: { limit: 10, windowMilliseconds: 15 * 60 * 1000 },
  setPassword: { limit: 10, windowMilliseconds: 15 * 60 * 1000 },
  changePassword: { limit: 10, windowMilliseconds: 15 * 60 * 1000 },
  // Each request only flags an account for an admin, so a few tries an hour is plenty.
  forgotPassword: { limit: 5, windowMilliseconds: 60 * 60 * 1000 },
  // Every page reload calls refresh once, so this is generous.
  refresh: { limit: 120, windowMilliseconds: 15 * 60 * 1000 },
};

const emailSchema = z.email();

const signInBodySchema = z.object({
  email: z.string().trim().toLowerCase(),
  // Not checked for length here: a wrong password of any length is just wrong.
  password: z.string().min(1).max(MAXIMUM_PASSWORD_LENGTH),
});

const setPasswordBodySchema = z.object({
  token: z.string().min(1),
  password: z
    .string()
    .min(MINIMUM_PASSWORD_LENGTH, {
      message: `Choose a password of at least ${String(MINIMUM_PASSWORD_LENGTH)} characters.`,
    })
    .max(MAXIMUM_PASSWORD_LENGTH),
});

const forgotPasswordBodySchema = z.object({ email: z.string().trim().toLowerCase().max(254) });

const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(MAXIMUM_PASSWORD_LENGTH),
  newPassword: z
    .string()
    .min(MINIMUM_PASSWORD_LENGTH, {
      message: `Choose a password of at least ${String(MINIMUM_PASSWORD_LENGTH)} characters.`,
    })
    .max(MAXIMUM_PASSWORD_LENGTH),
});

// The same answer for an unknown email, a wrong password, an account without
// a password yet and a deactivated account, so nobody can find out which
// emails have accounts.
const WRONG_SIGN_IN_MESSAGE = 'The email or password is not correct.';
const SIGN_IN_AGAIN_MESSAGE = 'Please sign in to continue.';

type AuthRouterDependencies = {
  database: Database;
  accessTokenSecret: string;
  // Lets through someone who still owes a new password, so they can change it.
  authenticateAllowingPasswordChange: RequestHandler;
  currentTime: () => Date;
  rateLimits: AuthRateLimits;
  // true in production: the refresh cookie is then sent over HTTPS only
  secureCookies: boolean;
};

export function createAuthRouter(dependencies: AuthRouterDependencies): Router {
  const {
    database,
    accessTokenSecret,
    authenticateAllowingPasswordChange,
    currentTime,
    rateLimits,
    secureCookies,
  } = dependencies;
  const router = Router();

  router.post(
    '/auth/login',
    createRateLimiter(rateLimits.signIn, 'Too many sign-in attempts. Please wait a few minutes.'),
    async (request, response) => {
      const body = parseRequestInput(signInBodySchema, request.body);
      const user = emailSchema.safeParse(body.email).success
        ? await database.user.findUnique({ where: { email: body.email } })
        : null;

      if (user === null || user.passwordHash === null) {
        await spendPasswordCheckTime(body.password);
        throw new AppError('unauthenticated', WRONG_SIGN_IN_MESSAGE);
      }
      const passwordIsCorrect = await verifyPassword(body.password, user.passwordHash);
      if (!passwordIsCorrect || !user.isActive) {
        throw new AppError('unauthenticated', WRONG_SIGN_IN_MESSAGE);
      }

      const now = currentTime();
      const refreshToken = generateRefreshToken();
      const session = await database.$transaction(async (transaction) => {
        const createdSession = await transaction.session.create({
          data: {
            userId: user.id,
            expiresAt: getSessionExpiry(now),
            refreshTokenHash: hashRefreshToken(refreshToken),
          },
        });
        await transaction.user.update({ where: { id: user.id }, data: { lastSignInAt: now } });
        await recordAuditEntry(transaction, {
          actorId: user.id,
          action: AuditAction.SIGNED_IN,
          entityType: 'user',
          entityId: user.id,
          details: {},
        });
        return createdSession;
      });
      const accessToken = await signAccessToken(
        { userId: user.id, sessionId: session.id },
        accessTokenSecret,
        now,
      );
      setRefreshCookie(response, refreshToken, session.expiresAt, secureCookies);
      response.json({ accessToken, user: toAuthUser(user) });
    },
  );

  // After a page reload the frontend has lost its in-memory token; the
  // httpOnly cookie proves this browser signed in. The session keeps its
  // original expiry (one working day): refreshing never extends it. The cookie
  // secret is replaced every time, so a stolen copy stops working as soon as
  // the real browser refreshes.
  router.post(
    '/auth/refresh',
    createRateLimiter(rateLimits.refresh, 'Too many attempts. Please wait a few minutes.'),
    async (request, response) => {
      const presentedToken = readRefreshCookie(request);
      if (presentedToken === null) {
        throw new AppError('unauthenticated', SIGN_IN_AGAIN_MESSAGE);
      }
      const now = currentTime();
      const session = await database.session.findUnique({
        where: { refreshTokenHash: hashRefreshToken(presentedToken) },
        include: { user: true },
      });
      const sessionIsUsable =
        session !== null &&
        session.revokedAt === null &&
        session.expiresAt > now &&
        session.user.isActive;
      if (!sessionIsUsable) {
        clearRefreshCookie(response, secureCookies);
        throw new AppError('unauthenticated', SIGN_IN_AGAIN_MESSAGE);
      }

      const nextRefreshToken = generateRefreshToken();
      await database.session.update({
        where: { id: session.id },
        data: { refreshTokenHash: hashRefreshToken(nextRefreshToken) },
      });
      const accessToken = await signAccessToken(
        { userId: session.userId, sessionId: session.id },
        accessTokenSecret,
        now,
      );
      setRefreshCookie(response, nextRefreshToken, session.expiresAt, secureCookies);
      response.json({ accessToken, user: toAuthUser(session.user) });
    },
  );

  router.post('/auth/logout', authenticateAllowingPasswordChange, async (request, response) => {
    const { sessionId } = getAuthentication(request);
    await database.session.update({
      where: { id: sessionId },
      data: { revokedAt: currentTime(), refreshTokenHash: null },
    });
    clearRefreshCookie(response, secureCookies);
    response.status(204).end();
  });

  router.get('/auth/me', authenticateAllowingPasswordChange, async (request, response) => {
    const user = await database.user.findUniqueOrThrow({
      where: { id: getAuthentication(request).userId },
    });
    response.json(toAuthUser(user));
  });

  // From the emailed link. Works once, and signs out every existing session.
  router.post(
    '/auth/set-password',
    createRateLimiter(rateLimits.setPassword, 'Too many attempts. Please wait a few minutes.'),
    async (request, response) => {
      const body = parseRequestInput(setPasswordBodySchema, request.body);
      const now = currentTime();
      const passwordHash = await hashPassword(body.password);

      await database.$transaction(async (transaction) => {
        const setupToken = await transaction.passwordSetupToken.findUnique({
          where: { tokenHash: hashPasswordSetupToken(body.token) },
          include: { user: true },
        });
        if (
          setupToken === null ||
          setupToken.usedAt !== null ||
          setupToken.expiresAt <= now ||
          !setupToken.user.isActive
        ) {
          throw new AppError(
            'validation_failed',
            'This link has expired or was already used. Ask for a new one.',
          );
        }
        await transaction.passwordSetupToken.update({
          where: { id: setupToken.id },
          data: { usedAt: now },
        });
        await transaction.user.update({
          where: { id: setupToken.userId },
          data: { passwordHash },
        });
        await transaction.session.updateMany({
          where: { userId: setupToken.userId, revokedAt: null },
          data: { revokedAt: now },
        });
        await recordAuditEntry(transaction, {
          actorId: null,
          action: AuditAction.PASSWORD_SET,
          entityType: 'user',
          entityId: setupToken.userId,
          details: {},
        });
      });
      response.status(204).end();
    },
  );

  // There is no email provider, so nothing is sent: this only flags the account
  // so a Pastor or System Admin sees "reset requested" and types a new password.
  // The answer is the same whether or not the email has an account.
  router.post(
    '/auth/forgot-password',
    createRateLimiter(rateLimits.forgotPassword, 'Too many requests. Please try again later.'),
    async (request, response) => {
      const body = parseRequestInput(forgotPasswordBodySchema, request.body);
      const user = emailSchema.safeParse(body.email).success
        ? await database.user.findUnique({ where: { email: body.email } })
        : null;
      if (user !== null && user.isActive) {
        await database.$transaction(async (transaction) => {
          await transaction.user.update({
            where: { id: user.id },
            data: { passwordResetRequestedAt: currentTime() },
          });
          await recordAuditEntry(transaction, {
            actorId: null,
            action: AuditAction.PASSWORD_RESET_REQUESTED,
            entityType: 'user',
            entityId: user.id,
            details: {},
          });
        });
      }
      response.status(204).end();
    },
  );

  // The person replaces a password they know (typed by an admin, or their own).
  // Their other sessions end; the one they are using stays signed in.
  router.post(
    '/auth/change-password',
    createRateLimiter(rateLimits.changePassword, 'Too many attempts. Please wait a few minutes.'),
    authenticateAllowingPasswordChange,
    async (request, response) => {
      const { userId, sessionId } = getAuthentication(request);
      const body = parseRequestInput(changePasswordBodySchema, request.body);
      const user = await database.user.findUniqueOrThrow({ where: { id: userId } });

      const currentPasswordIsCorrect =
        user.passwordHash !== null &&
        (await verifyPassword(body.currentPassword, user.passwordHash));
      if (!currentPasswordIsCorrect) {
        throw new AppError('validation_failed', 'The current password is not correct.');
      }
      if (body.newPassword === body.currentPassword) {
        throw new AppError(
          'validation_failed',
          'Choose a new password that is different from the current one.',
        );
      }
      const passwordHash = await hashPassword(body.newPassword);

      await database.$transaction(async (transaction) => {
        await transaction.user.update({
          where: { id: userId },
          data: { passwordHash, mustChangePassword: false, passwordResetRequestedAt: null },
        });
        await transaction.session.updateMany({
          where: { userId, revokedAt: null, id: { not: sessionId } },
          data: { revokedAt: currentTime() },
        });
        await recordAuditEntry(transaction, {
          actorId: userId,
          action: AuditAction.PASSWORD_SET,
          entityType: 'user',
          entityId: userId,
          details: {},
        });
      });
      response.status(204).end();
    },
  );

  return router;
}
