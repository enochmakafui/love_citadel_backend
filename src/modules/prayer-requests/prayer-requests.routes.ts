import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Prisma, PrayerRequest } from '../../generated/prisma/client.js';
import { AuditAction } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { idParamsSchema } from '../../http/input-schemas.js';
import { buildPage, pageQuerySchema, toSkipTake } from '../../http/pagination.js';
import { parseRequestInput } from '../../http/validation.js';
import type { Database } from '../../lib/database.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';

const listQuerySchema = pageQuerySchema.extend({
  status: z.enum(['unread', 'all']).default('unread'),
});

/** The frontend's StaffPrayerRequest (src/types/prayerRequests.ts). */
function toPrayerRequestResponse(prayerRequest: PrayerRequest) {
  return {
    id: prayerRequest.id,
    name: prayerRequest.name,
    contact: prayerRequest.contact,
    request: prayerRequest.request,
    isAnonymous: prayerRequest.isAnonymous,
    createdAt: prayerRequest.createdAt.toISOString(),
    readAt: prayerRequest.readAt?.toISOString() ?? null,
  };
}

type PrayerRequestsRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  currentTime: () => Date;
};

/**
 * Prayer requests sent from the website (PRD 5.10). Private: only the Pastor
 * reads them (decided 2026-11-30). The request text is never written to the
 * audit log or the server logs.
 */
export function createPrayerRequestsRouter(dependencies: PrayerRequestsRouterDependencies): Router {
  const { database, authenticate, currentTime } = dependencies;
  const router = Router();
  const canViewPrayerRequests = [authenticate, requirePermission('prayerRequests.view')];

  router.get('/prayer-requests', ...canViewPrayerRequests, async (request, response) => {
    const query = parseRequestInput(listQuerySchema, request.query);
    const where: Prisma.PrayerRequestWhereInput = query.status === 'unread' ? { readAt: null } : {};
    const [prayerRequests, totalElements, unreadCount] = await Promise.all([
      database.prayerRequest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(query),
      }),
      database.prayerRequest.count({ where }),
      database.prayerRequest.count({ where: { readAt: null } }),
    ]);
    response.json({
      ...buildPage(prayerRequests.map(toPrayerRequestResponse), totalElements, query),
      unreadCount,
    });
  });

  router.put('/prayer-requests/:id/read', ...canViewPrayerRequests, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    const updated = await database.$transaction(async (transaction) => {
      const existing = await transaction.prayerRequest.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', 'This prayer request no longer exists.');
      }
      if (existing.readAt !== null) {
        return existing;
      }
      const marked = await transaction.prayerRequest.update({
        where: { id },
        data: { readAt: currentTime() },
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.PRAYER_REQUEST_MARKED_READ,
        entityType: 'prayer_request',
        entityId: id,
        details: {},
      });
      return marked;
    });
    response.json(toPrayerRequestResponse(updated));
  });

  return router;
}
