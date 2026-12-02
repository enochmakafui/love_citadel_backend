import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditAction, TestimonyStatus } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { idParamsSchema } from '../../http/input-schemas.js';
import { buildPage, pageQuerySchema, toSkipTake } from '../../http/pagination.js';
import { parseRequestInput } from '../../http/validation.js';
import type { Database } from '../../lib/database.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';

const listQuerySchema = pageQuerySchema.extend({
  status: z.enum(['pending', 'published', 'hidden', 'all']).default('pending'),
});

const STATUS_FILTERS = {
  pending: TestimonyStatus.PENDING,
  published: TestimonyStatus.PUBLISHED,
  hidden: TestimonyStatus.HIDDEN,
} as const;

type TestimonyWithReviewer = Prisma.TestimonyGetPayload<{
  include: { reviewedBy: { select: { fullName: true } } };
}>;

const REVIEWER_INCLUDE = { reviewedBy: { select: { fullName: true } } } as const;
const TESTIMONY_NOT_FOUND = 'This testimony no longer exists.';

/** The frontend's StaffTestimony (src/types/testimonies.ts). */
function toTestimonyResponse(testimony: TestimonyWithReviewer) {
  return {
    id: testimony.id,
    name: testimony.name,
    contact: testimony.contact,
    message: testimony.message,
    isAnonymous: testimony.isAnonymous,
    status: testimony.status,
    createdAt: testimony.createdAt.toISOString(),
    reviewedAt: testimony.reviewedAt?.toISOString() ?? null,
    reviewedBy: testimony.reviewedBy?.fullName ?? null,
  };
}

type TestimoniesRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  currentTime: () => Date;
};

/**
 * Testimonies sent from the website. They stay private until the Secretary
 * publishes one; only published ones reach the public site. The message is
 * never written to the audit log or the server logs.
 */
export function createTestimoniesRouter(dependencies: TestimoniesRouterDependencies): Router {
  const { database, authenticate, currentTime } = dependencies;
  const router = Router();
  const canManageTestimonies = [authenticate, requirePermission('testimonies.manage')];

  router.get('/testimonies', ...canManageTestimonies, async (request, response) => {
    const query = parseRequestInput(listQuerySchema, request.query);
    const where: Prisma.TestimonyWhereInput =
      query.status === 'all' ? {} : { status: STATUS_FILTERS[query.status] };
    const [testimonies, totalElements, pendingCount] = await Promise.all([
      database.testimony.findMany({
        where,
        include: REVIEWER_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(query),
      }),
      database.testimony.count({ where }),
      database.testimony.count({ where: { status: TestimonyStatus.PENDING } }),
    ]);
    response.json({
      ...buildPage(testimonies.map(toTestimonyResponse), totalElements, query),
      pendingCount,
    });
  });

  async function review(
    request: Parameters<RequestHandler>[0],
    status: 'PUBLISHED' | 'HIDDEN',
  ): Promise<TestimonyWithReviewer> {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    return database.$transaction(async (transaction) => {
      const existing = await transaction.testimony.findUnique({
        where: { id },
        include: REVIEWER_INCLUDE,
      });
      if (existing === null) {
        throw new AppError('not_found', TESTIMONY_NOT_FOUND);
      }
      if (existing.status === status) {
        return existing;
      }
      const now = currentTime();
      const updated = await transaction.testimony.update({
        where: { id },
        data: {
          status,
          publishedAt: status === 'PUBLISHED' ? now : null,
          reviewedById: actorId,
          reviewedAt: now,
        },
        include: REVIEWER_INCLUDE,
      });
      await recordAuditEntry(transaction, {
        actorId,
        action:
          status === 'PUBLISHED' ? AuditAction.TESTIMONY_PUBLISHED : AuditAction.TESTIMONY_HIDDEN,
        entityType: 'testimony',
        entityId: id,
        details: { from: existing.status },
      });
      return updated;
    });
  }

  router.put('/testimonies/:id/publish', ...canManageTestimonies, async (request, response) => {
    response.json(toTestimonyResponse(await review(request, 'PUBLISHED')));
  });

  // Also how a pending testimony is turned down, and how a published one is taken down.
  router.put('/testimonies/:id/hide', ...canManageTestimonies, async (request, response) => {
    response.json(toTestimonyResponse(await review(request, 'HIDDEN')));
  });

  return router;
}
