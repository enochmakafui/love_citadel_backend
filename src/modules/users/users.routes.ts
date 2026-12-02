import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AuditAction, StaffRole } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { parseRequestInput } from '../../http/validation.js';
import { isUniqueViolation, type Database } from '../../lib/database.js';
import {
  hashPassword,
  MAXIMUM_PASSWORD_LENGTH,
  MINIMUM_PASSWORD_LENGTH,
} from '../../lib/password.js';
import { createRateLimiter, type RateLimit } from '../../lib/rate-limit.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';
import { toStaffUserSummary } from '../auth/staff-user.js';

const passwordSchema = z
  .string()
  .min(MINIMUM_PASSWORD_LENGTH, {
    message: `Choose a password of at least ${String(MINIMUM_PASSWORD_LENGTH)} characters.`,
  })
  .max(MAXIMUM_PASSWORD_LENGTH);

const createUserBodySchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ message: 'Enter a valid email address.' })),
  role: z.enum(StaffRole),
  password: passwordSchema,
});

const resetPasswordBodySchema = z.object({ password: passwordSchema });

const changeUserBodySchema = z
  .object({
    role: z.enum(StaffRole).optional(),
    active: z.boolean().optional(),
  })
  .refine((body) => body.role !== undefined || body.active !== undefined, {
    message: 'Send a role or an active status to change.',
  });

// Each one hashes a password (deliberately slow), so a stolen admin token cannot be used to hammer the server.
const PASSWORD_WRITE_LIMIT: RateLimit = { limit: 30, windowMilliseconds: 15 * 60 * 1000 };

const userParamsSchema = z.object({ id: z.uuid() });

type UsersRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  currentTime: () => Date;
};

/**
 * Staff accounts (PRD 5.2). There is no public registration: only the Pastor
 * and the System Admin (users.manage) create accounts and type the first
 * password themselves (there is no email provider). Because the admin knows
 * it, the person must choose their own at first sign-in (mustChangePassword).
 * Accounts are deactivated, never deleted.
 */
export function createUsersRouter(dependencies: UsersRouterDependencies): Router {
  const { database, authenticate, currentTime } = dependencies;
  const router = Router();
  const canManageUsers = [authenticate, requirePermission('users.manage')];
  const passwordWriteLimiter = createRateLimiter(
    PASSWORD_WRITE_LIMIT,
    'Too many attempts. Please wait a few minutes.',
  );

  router.get('/users', ...canManageUsers, async (_request, response) => {
    const users = await database.user.findMany({ orderBy: { fullName: 'asc' } });
    response.json(users.map(toStaffUserSummary));
  });

  router.post('/users', passwordWriteLimiter, ...canManageUsers, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { password, ...profile } = parseRequestInput(createUserBodySchema, request.body);
    const passwordHash = await hashPassword(password);

    try {
      const user = await database.$transaction(async (transaction) => {
        const created = await transaction.user.create({
          data: { ...profile, passwordHash, mustChangePassword: true },
        });
        await recordAuditEntry(transaction, {
          actorId,
          action: AuditAction.USER_CREATED,
          entityType: 'user',
          entityId: created.id,
          details: { role: created.role },
        });
        return created;
      });
      response.status(201).json(toStaffUserSummary(user));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError('conflict', 'There is already an account with this email.');
      }
      throw error;
    }
  });

  router.patch('/users/:id', ...canManageUsers, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const params = parseRequestInput(userParamsSchema, request.params);
    const changes = parseRequestInput(changeUserBodySchema, request.body);

    // Stops someone locking themselves (and possibly everyone) out by mistake.
    if (params.id === actorId) {
      throw new AppError('forbidden', 'You cannot change your own role or deactivate yourself.');
    }

    const user = await database.$transaction(async (transaction) => {
      const existing = await transaction.user.findUnique({ where: { id: params.id } });
      if (existing === null) {
        throw new AppError('not_found', 'No staff account with that id.');
      }
      const updated = await transaction.user.update({
        where: { id: params.id },
        data: {
          ...(changes.role === undefined ? {} : { role: changes.role }),
          ...(changes.active === undefined ? {} : { isActive: changes.active }),
        },
      });
      if (changes.role !== undefined && changes.role !== existing.role) {
        await recordAuditEntry(transaction, {
          actorId,
          action: AuditAction.USER_ROLE_CHANGED,
          entityType: 'user',
          entityId: updated.id,
          details: { from: existing.role, to: updated.role },
        });
      }
      if (changes.active !== undefined && changes.active !== existing.isActive) {
        await recordAuditEntry(transaction, {
          actorId,
          action: changes.active ? AuditAction.USER_ACTIVATED : AuditAction.USER_DEACTIVATED,
          entityType: 'user',
          entityId: updated.id,
          details: {},
        });
      }
      if (changes.active === false) {
        // Signed out everywhere at once, not when their token runs out.
        await transaction.session.updateMany({
          where: { userId: updated.id, revokedAt: null },
          data: { revokedAt: currentTime() },
        });
      }
      return updated;
    });
    response.json(toStaffUserSummary(user));
  });

  // Without email there is no "forgot password": the admin types a new one.
  router.put(
    '/users/:id/password',
    passwordWriteLimiter,
    ...canManageUsers,
    async (request, response) => {
      const actorId = getAuthentication(request).userId;
      const params = parseRequestInput(userParamsSchema, request.params);
      const body = parseRequestInput(resetPasswordBodySchema, request.body);

      if (params.id === actorId) {
        throw new AppError('forbidden', 'Use Change password to change your own password.');
      }
      const passwordHash = await hashPassword(body.password);

      await database.$transaction(async (transaction) => {
        const existing = await transaction.user.findUnique({ where: { id: params.id } });
        if (existing === null) {
          throw new AppError('not_found', 'No staff account with that id.');
        }
        await transaction.user.update({
          where: { id: params.id },
          data: { passwordHash, mustChangePassword: true, passwordResetRequestedAt: null },
        });
        await transaction.session.updateMany({
          where: { userId: params.id, revokedAt: null },
          data: { revokedAt: currentTime() },
        });
        await recordAuditEntry(transaction, {
          actorId,
          action: AuditAction.PASSWORD_RESET_BY_ADMIN,
          entityType: 'user',
          entityId: params.id,
          details: {},
        });
      });
      response.status(204).end();
    },
  );

  return router;
}
