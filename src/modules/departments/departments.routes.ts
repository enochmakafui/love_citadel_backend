import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditAction, StaffRole } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { buildValidationError, parseRequestInput } from '../../http/validation.js';
import { isUniqueViolation, type Database } from '../../lib/database.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';

const departmentInputSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500),
  leaderMemberId: z.uuid().nullable(),
  active: z.boolean(),
});

const departmentParamsSchema = z.object({ id: z.uuid() });

const DEPARTMENT_INCLUDE = {
  leader: { select: { fullName: true } },
  _count: { select: { members: true } },
} as const satisfies Prisma.DepartmentInclude;

type DepartmentWithLeader = Prisma.DepartmentGetPayload<{ include: typeof DEPARTMENT_INCLUDE }>;

/** The frontend's Department (src/types/departments.ts). */
function toDepartmentResponse(department: DepartmentWithLeader) {
  return {
    id: department.id,
    name: department.name,
    description: department.description,
    leaderMemberId: department.leaderMemberId,
    leaderName: department.leader?.fullName ?? null,
    memberCount: department._count.members,
    active: department.isActive,
  };
}

const DUPLICATE_NAME_MESSAGE = 'There is already a department with this name.';

/**
 * A Department Leader sees only the departments they lead: those whose leader
 * is the member record linked to their account (none if it is not linked).
 * Everyone else with departments.view sees them all.
 */
export function departmentsVisibleTo(request: Request): Prisma.DepartmentWhereInput {
  const authentication = getAuthentication(request);
  if (authentication.role !== StaffRole.DEPARTMENT_LEADER) {
    return {};
  }
  if (authentication.memberId === null) {
    // matches no department
    return { id: { in: [] } };
  }
  return { leaderMemberId: authentication.memberId };
}

type DepartmentsRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
};

/** Departments and ministries (PRD 5.5). */
export function createDepartmentsRouter(dependencies: DepartmentsRouterDependencies): Router {
  const { database, authenticate } = dependencies;
  const router = Router();
  const canViewDepartments = [authenticate, requirePermission('departments.view')];
  const canManageDepartments = [authenticate, requirePermission('departments.manage')];

  router.get('/departments', ...canViewDepartments, async (request, response) => {
    const departments = await database.department.findMany({
      where: departmentsVisibleTo(request),
      include: DEPARTMENT_INCLUDE,
      orderBy: { name: 'asc' },
    });
    response.json(departments.map(toDepartmentResponse));
  });

  router.get('/departments/:id/members', ...canViewDepartments, async (request, response) => {
    const params = parseRequestInput(departmentParamsSchema, request.params);
    const department = await database.department.findFirst({
      where: { id: params.id, ...departmentsVisibleTo(request) },
      select: { id: true },
    });
    if (department === null) {
      throw new AppError('not_found', 'No department with that id.');
    }
    const members = await database.member.findMany({
      where: { departments: { some: { departmentId: params.id } } },
      select: { id: true, fullName: true, phone: true },
      orderBy: { fullName: 'asc' },
    });
    response.json(members);
  });

  router.post('/departments', ...canManageDepartments, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const input = parseRequestInput(departmentInputSchema, request.body);
    // A new department has no members yet, so nobody in it can lead it.
    if (input.leaderMemberId !== null) {
      throw buildValidationError([
        { path: 'leaderMemberId', message: 'Add members first, then choose a leader from them.' },
      ]);
    }
    try {
      const department = await database.$transaction(async (transaction) => {
        const created = await transaction.department.create({
          data: { name: input.name, description: input.description, isActive: input.active },
          include: DEPARTMENT_INCLUDE,
        });
        await recordAuditEntry(transaction, {
          actorId,
          action: AuditAction.DEPARTMENT_CREATED,
          entityType: 'department',
          entityId: created.id,
          details: { name: created.name },
        });
        return created;
      });
      response.status(201).json(toDepartmentResponse(department));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError('conflict', DUPLICATE_NAME_MESSAGE);
      }
      throw error;
    }
  });

  router.put('/departments/:id', ...canManageDepartments, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const params = parseRequestInput(departmentParamsSchema, request.params);
    const input = parseRequestInput(departmentInputSchema, request.body);
    try {
      const department = await database.$transaction(async (transaction) => {
        const existing = await transaction.department.findUnique({ where: { id: params.id } });
        if (existing === null) {
          throw new AppError('not_found', 'No department with that id.');
        }
        if (input.leaderMemberId !== null) {
          const leaderIsMember = await transaction.memberDepartment.count({
            where: { departmentId: params.id, memberId: input.leaderMemberId },
          });
          if (leaderIsMember === 0) {
            throw buildValidationError([
              {
                path: 'leaderMemberId',
                message: 'The leader must be a member of this department.',
              },
            ]);
          }
        }
        const updated = await transaction.department.update({
          where: { id: params.id },
          data: {
            name: input.name,
            description: input.description,
            leaderMemberId: input.leaderMemberId,
            isActive: input.active,
          },
          include: DEPARTMENT_INCLUDE,
        });
        await recordAuditEntry(transaction, {
          actorId,
          action: AuditAction.DEPARTMENT_UPDATED,
          entityType: 'department',
          entityId: updated.id,
          details: {
            name: updated.name,
            leaderMemberId: updated.leaderMemberId,
            active: updated.isActive,
          },
        });
        return updated;
      });
      response.json(toDepartmentResponse(department));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError('conflict', DUPLICATE_NAME_MESSAGE);
      }
      throw error;
    }
  });

  return router;
}
