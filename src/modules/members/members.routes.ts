import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditAction, MembershipCategory } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { buildPage, pageQuerySchema, toSkipTake } from '../../http/pagination.js';
import { buildValidationError, parseRequestInput } from '../../http/validation.js';
import type { Database } from '../../lib/database.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';
import {
  listMemberChanges,
  MEMBER_INCLUDE,
  memberInputSchema,
  toMemberResponse,
  toMemberData,
  toMemberSnapshot,
} from './member.js';

const listQuerySchema = pageQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  category: z.enum(MembershipCategory).optional(),
  departmentId: z.uuid().optional(),
});

const memberParamsSchema = z.object({ id: z.uuid() });

/** Refuses department ids that do not exist, naming the field like a form error. */
async function checkDepartmentsExist(
  transaction: Prisma.TransactionClient,
  departmentIds: string[],
): Promise<void> {
  const uniqueIds = [...new Set(departmentIds)];
  const foundCount = await transaction.department.count({ where: { id: { in: uniqueIds } } });
  if (foundCount !== uniqueIds.length) {
    throw buildValidationError([
      { path: 'departmentIds', message: 'Choose departments from the list.' },
    ]);
  }
}

type MembersRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
};

/** Member records (PRD 5.3). Members have no account: the Secretary registers them. */
export function createMembersRouter(dependencies: MembersRouterDependencies): Router {
  const { database, authenticate } = dependencies;
  const router = Router();
  const canViewMembers = [authenticate, requirePermission('members.view')];
  const canManageMembers = [authenticate, requirePermission('members.manage')];

  router.get('/members', ...canViewMembers, async (request, response) => {
    const query = parseRequestInput(listQuerySchema, request.query);
    const where: Prisma.MemberWhereInput = {
      ...(query.search === undefined || query.search === ''
        ? {}
        : {
            OR: [
              { fullName: { contains: query.search, mode: 'insensitive' } },
              { phone: { contains: query.search.replace(/\s/g, '') } },
              { email: { contains: query.search, mode: 'insensitive' } },
            ],
          }),
      ...(query.category === undefined ? {} : { category: query.category }),
      ...(query.departmentId === undefined
        ? {}
        : { departments: { some: { departmentId: query.departmentId } } }),
    };
    const [members, totalElements] = await database.$transaction([
      database.member.findMany({
        where,
        include: MEMBER_INCLUDE,
        orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
        ...toSkipTake(query),
      }),
      database.member.count({ where }),
    ]);
    response.json(buildPage(members.map(toMemberResponse), totalElements, query));
  });

  router.post('/members', ...canManageMembers, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const input = parseRequestInput(memberInputSchema, request.body);

    const member = await database.$transaction(async (transaction) => {
      await checkDepartmentsExist(transaction, input.departmentIds);
      const created = await transaction.member.create({
        data: {
          ...toMemberData(input),
          departments: {
            create: [...new Set(input.departmentIds)].map((departmentId) => ({ departmentId })),
          },
        },
        include: MEMBER_INCLUDE,
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.MEMBER_REGISTERED,
        entityType: 'member',
        entityId: created.id,
        details: { category: created.category },
      });
      return created;
    });
    response.status(201).json(toMemberResponse(member));
  });

  router.put('/members/:id', ...canManageMembers, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const params = parseRequestInput(memberParamsSchema, request.params);
    const input = parseRequestInput(memberInputSchema, request.body);

    const member = await database.$transaction(async (transaction) => {
      const existing = await transaction.member.findUnique({
        where: { id: params.id },
        include: MEMBER_INCLUDE,
      });
      if (existing === null) {
        throw new AppError('not_found', 'No member with that id.');
      }
      await checkDepartmentsExist(transaction, input.departmentIds);
      const updated = await transaction.member.update({
        where: { id: params.id },
        data: {
          ...toMemberData(input),
          departments: {
            deleteMany: {},
            create: [...new Set(input.departmentIds)].map((departmentId) => ({ departmentId })),
          },
        },
        include: MEMBER_INCLUDE,
      });
      // Someone taken out of a department can no longer lead it.
      await transaction.department.updateMany({
        where: { leaderMemberId: params.id, id: { notIn: input.departmentIds } },
        data: { leaderMemberId: null },
      });

      const changes = listMemberChanges(
        toMemberSnapshot(toMemberResponse(existing)),
        toMemberSnapshot(toMemberResponse(updated)),
      );
      if (changes.length > 0) {
        await transaction.memberHistoryEntry.createMany({
          data: changes.map((change) => ({ ...change, memberId: params.id, changedById: actorId })),
        });
        await recordAuditEntry(transaction, {
          actorId,
          action: AuditAction.MEMBER_UPDATED,
          entityType: 'member',
          entityId: params.id,
          details: { fields: changes.map((change) => change.field) },
        });
      }
      return updated;
    });
    response.json(toMemberResponse(member));
  });

  router.get('/members/:id/history', ...canViewMembers, async (request, response) => {
    const params = parseRequestInput(memberParamsSchema, request.params);
    const memberExists = await database.member.count({ where: { id: params.id } });
    if (memberExists === 0) {
      throw new AppError('not_found', 'No member with that id.');
    }
    const entries = await database.memberHistoryEntry.findMany({
      where: { memberId: params.id },
      include: { changedBy: { select: { fullName: true } } },
      orderBy: [{ changedAt: 'desc' }, { id: 'desc' }],
    });
    response.json(
      entries.map((entry) => ({
        id: entry.id,
        field: entry.field,
        oldValue: entry.oldValue,
        newValue: entry.newValue,
        changedBy: entry.changedBy.fullName,
        changedAt: entry.changedAt.toISOString(),
      })),
    );
  });

  // Photos go to cloud object storage, which is not chosen yet (PRD 17,
  // hosting). Until it is, the upload answers 503 and the member is saved
  // without a photo.
  router.post('/members/:id/photo', ...canManageMembers, () => {
    throw new AppError(
      'service_unavailable',
      'Photo uploads are not set up yet. The member was saved without a photo.',
    );
  });

  return router;
}
