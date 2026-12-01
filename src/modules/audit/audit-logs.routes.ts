import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AuditAction } from '../../generated/prisma/enums.js';
import { buildPage, pageQuerySchema, toSkipTake } from '../../http/pagination.js';
import { parseRequestInput } from '../../http/validation.js';
import type { Database } from '../../lib/database.js';
import { requirePermission } from '../auth/authentication.js';
import { AUDIT_ENTITY_TYPES } from './audit-log.js';

const listQuerySchema = pageQuerySchema.extend({
  action: z.enum(AuditAction).optional(),
  entityType: z.enum(AUDIT_ENTITY_TYPES).optional(),
});

type AuditLogsRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
};

/** Read-only, newest first. The log itself is append-only in the database. */
export function createAuditLogsRouter(dependencies: AuditLogsRouterDependencies): Router {
  const { database, authenticate } = dependencies;
  const router = Router();

  router.get(
    '/audit-logs',
    authenticate,
    requirePermission('audit.view'),
    async (request, response) => {
      const query = parseRequestInput(listQuerySchema, request.query);
      const where = {
        ...(query.action === undefined ? {} : { action: query.action }),
        ...(query.entityType === undefined ? {} : { entityType: query.entityType }),
      };
      const [entries, totalElements] = await database.$transaction([
        database.auditLogEntry.findMany({
          where,
          include: { actor: { select: { fullName: true } } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          ...toSkipTake(query),
        }),
        database.auditLogEntry.count({ where }),
      ]);
      const content = entries.map((entry) => ({
        id: entry.id,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        actorName: entry.actor?.fullName ?? null,
        details: entry.details,
        createdAt: entry.createdAt.toISOString(),
      }));
      response.json(buildPage(content, totalElements, query));
    },
  );

  return router;
}
