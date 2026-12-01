import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditAction } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { parseRequestInput } from '../../http/validation.js';
import {
  calendarDateSchema,
  formatCalendarDate,
  todayInAccra,
  toCalendarDate,
} from '../../lib/calendar-date.js';
import { isUniqueViolation, type Database } from '../../lib/database.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';

const MAXIMUM_HEAD_COUNT = 100_000;

const attendanceInputSchema = z
  .object({
    serviceName: z.string().trim().min(2).max(120),
    date: calendarDateSchema,
    total: z.number().int().min(0).max(MAXIMUM_HEAD_COUNT),
    firstTimeVisitors: z.number().int().min(0).max(MAXIMUM_HEAD_COUNT),
    notes: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .transform((notes) => (notes === null || notes === '' ? null : notes)),
  })
  // First-time visitors are part of the total, never added to it (PRD 5.4).
  .refine((input) => input.firstTimeVisitors <= input.total, {
    message: 'First-time visitors are part of the total, so they cannot be more than it.',
    path: ['firstTimeVisitors'],
  });

const correctionInputSchema = attendanceInputSchema.and(
  z.object({ reason: z.string().trim().min(3).max(300) }),
);

const listQuerySchema = z.object({
  serviceName: z.string().trim().max(120).optional(),
  from: calendarDateSchema.optional(),
  to: calendarDateSchema.optional(),
});

const attendanceParamsSchema = z.object({ id: z.uuid() });

const DUPLICATE_MESSAGE = 'Attendance for this service and date is already recorded.';
const FUTURE_DATE_MESSAGE = 'Attendance cannot be recorded for a date in the future.';

const ATTENDANCE_INCLUDE = {
  recordedBy: { select: { fullName: true } },
} as const satisfies Prisma.AttendanceRecordInclude;

type AttendanceWithRecorder = Prisma.AttendanceRecordGetPayload<{
  include: typeof ATTENDANCE_INCLUDE;
}>;

/** The frontend's AttendanceRecord (src/types/attendance.ts). */
function toAttendanceResponse(record: AttendanceWithRecorder) {
  return {
    id: record.id,
    serviceName: record.serviceName,
    date: formatCalendarDate(record.serviceDate),
    total: record.total,
    firstTimeVisitors: record.firstTimeVisitors,
    notes: record.notes,
    recordedBy: record.recordedBy.fullName,
    corrected: record.correctedAt !== null,
  };
}

type AttendanceRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  currentTime: () => Date;
};

/** Aggregate attendance (PRD 5.4): head counts per service, never per member. */
export function createAttendanceRouter(dependencies: AttendanceRouterDependencies): Router {
  const { database, authenticate, currentTime } = dependencies;
  const router = Router();
  const canViewAttendance = [authenticate, requirePermission('attendance.view')];
  const canManageAttendance = [authenticate, requirePermission('attendance.manage')];

  router.get('/attendance', ...canViewAttendance, async (request, response) => {
    const query = parseRequestInput(listQuerySchema, request.query);
    const records = await database.attendanceRecord.findMany({
      where: {
        ...(query.serviceName === undefined || query.serviceName === ''
          ? {}
          : { serviceName: { contains: query.serviceName, mode: 'insensitive' } }),
        serviceDate: {
          ...(query.from === undefined ? {} : { gte: toCalendarDate(query.from) }),
          ...(query.to === undefined ? {} : { lte: toCalendarDate(query.to) }),
        },
      },
      include: ATTENDANCE_INCLUDE,
      orderBy: [{ serviceDate: 'desc' }, { serviceName: 'asc' }],
    });
    response.json(records.map(toAttendanceResponse));
  });

  router.post('/attendance', ...canManageAttendance, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const input = parseRequestInput(attendanceInputSchema, request.body);
    if (input.date > todayInAccra(currentTime())) {
      throw new AppError('validation_failed', FUTURE_DATE_MESSAGE);
    }
    try {
      const record = await database.$transaction(async (transaction) => {
        const created = await transaction.attendanceRecord.create({
          data: {
            serviceName: input.serviceName,
            serviceDate: toCalendarDate(input.date),
            total: input.total,
            firstTimeVisitors: input.firstTimeVisitors,
            notes: input.notes,
            recordedById: actorId,
          },
          include: ATTENDANCE_INCLUDE,
        });
        await recordAuditEntry(transaction, {
          actorId,
          action: AuditAction.ATTENDANCE_RECORDED,
          entityType: 'attendance_record',
          entityId: created.id,
          details: { serviceName: created.serviceName, date: input.date, total: created.total },
        });
        return created;
      });
      response.status(201).json(toAttendanceResponse(record));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError('conflict', DUPLICATE_MESSAGE);
      }
      throw error;
    }
  });

  // A correction keeps the figures it replaces, with the reason, so the
  // original is never lost.
  router.put('/attendance/:id', ...canManageAttendance, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const params = parseRequestInput(attendanceParamsSchema, request.params);
    const input = parseRequestInput(correctionInputSchema, request.body);
    if (input.date > todayInAccra(currentTime())) {
      throw new AppError('validation_failed', FUTURE_DATE_MESSAGE);
    }
    try {
      const record = await database.$transaction(async (transaction) => {
        const existing = await transaction.attendanceRecord.findUnique({
          where: { id: params.id },
        });
        if (existing === null) {
          throw new AppError('not_found', 'No attendance record with that id.');
        }
        const previousFigures = {
          serviceName: existing.serviceName,
          date: formatCalendarDate(existing.serviceDate),
          total: existing.total,
          firstTimeVisitors: existing.firstTimeVisitors,
          notes: existing.notes,
        };
        await transaction.attendanceCorrection.create({
          data: {
            attendanceRecordId: existing.id,
            reason: input.reason,
            previousFigures,
            correctedById: actorId,
          },
        });
        const updated = await transaction.attendanceRecord.update({
          where: { id: existing.id },
          data: {
            serviceName: input.serviceName,
            serviceDate: toCalendarDate(input.date),
            total: input.total,
            firstTimeVisitors: input.firstTimeVisitors,
            notes: input.notes,
            correctedAt: currentTime(),
          },
          include: ATTENDANCE_INCLUDE,
        });
        await recordAuditEntry(transaction, {
          actorId,
          action: AuditAction.ATTENDANCE_CORRECTED,
          entityType: 'attendance_record',
          entityId: updated.id,
          details: { reason: input.reason, before: previousFigures },
        });
        return updated;
      });
      response.json(toAttendanceResponse(record));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError('conflict', DUPLICATE_MESSAGE);
      }
      throw error;
    }
  });

  return router;
}
