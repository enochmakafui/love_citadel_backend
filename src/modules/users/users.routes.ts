import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AuditAction, StaffRole } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { parseRequestInput } from '../../http/validation.js';
import { isUniqueViolation, type Database } from '../../lib/database.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';
import {
  buildPasswordSetupLink,
  generatePasswordSetupToken,
  hashPasswordSetupToken,
  PASSWORD_SETUP_LIFETIME_MILLISECONDS,
  type PasswordSetupLinkSender,
} from '../auth/password-setup.js';
import { toStaffUserSummary } from '../auth/staff-user.js';

const createUserBodySchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ message: 'Enter a valid email address.' })),
  role: z.enum(StaffRole),
});

const changeUserBodySchema = z
  .object({
    role: z.enum(StaffRole).optional(),
    active: z.boolean().optional(),
  })
  .refine((body) => body.role !== undefined || body.active !== undefined, {
    message: 'Send a role or an active status to change.',
  });

const userParamsSchema = z.object({ id: z.uuid() });

type UsersRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  passwordSetupLinkSender: PasswordSetupLinkSender;
  frontendUrl: string;
  currentTime: () => Date;
};

/**
 * Staff accounts (PRD 5.2). There is no public registration: only the Pastor
 * and the System Admin (users.manage) create accounts. A new person gets an
 * emailed link to choose their own password; nobody else ever sees it.
 * Accounts are deactivated, never deleted.
 */
export function createUsersRouter(dependencies: UsersRouterDependencies): Router {
  const { database, authenticate, passwordSetupLinkSender, frontendUrl, currentTime } =
    dependencies;
  const router = Router();
  const canManageUsers = [authenticate, requirePermission('users.manage')];

  router.get('/users', ...canManageUsers, async (_request, response) => {
    const users = await database.user.findMany({ orderBy: { fullName: 'asc' } });
    response.json(users.map(toStaffUserSummary));
  });

  router.post('/users', ...canManageUsers, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const body = parseRequestInput(createUserBodySchema, request.body);
    const token = generatePasswordSetupToken();
    const now = currentTime();

    try {
      const user = await database.$transaction(async (transaction) => {
        const created = await transaction.user.create({ data: body });
        await transaction.passwordSetupToken.create({
          data: {
            userId: created.id,
            tokenHash: hashPasswordSetupToken(token),
            expiresAt: new Date(now.getTime() + PASSWORD_SETUP_LIFETIME_MILLISECONDS),
          },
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
      await passwordSetupLinkSender.send({
        email: user.email,
        fullName: user.fullName,
        link: buildPasswordSetupLink(frontendUrl, token),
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

  return router;
}
