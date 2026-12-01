import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditAction } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { idParamsSchema, optionalText, storedFileUrlSchema } from '../../http/input-schemas.js';
import { parseRequestInput } from '../../http/validation.js';
import {
  calendarDateSchema,
  formatCalendarDate,
  formatOptionalCalendarDate,
  timeOfDaySchema,
  toCalendarDate,
} from '../../lib/calendar-date.js';
import type { Database } from '../../lib/database.js';
import type { FileStorage } from '../../lib/file-storage.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';

const eventInputSchema = z
  .object({
    title: z.string().trim().min(2).max(150),
    description: z.string().trim().max(4000),
    category: optionalText(60),
    startDate: calendarDateSchema,
    endDate: calendarDateSchema.nullable(),
    startTime: timeOfDaySchema.nullable(),
    endTime: timeOfDaySchema.nullable(),
    venue: z.string().trim().min(2).max(150),
    imageUrl: storedFileUrlSchema,
    isPublished: z.boolean(),
  })
  .refine((input) => input.endDate === null || input.endDate >= input.startDate, {
    message: 'The end date cannot be before the start date.',
    path: ['endDate'],
  })
  .refine((input) => input.endTime === null || input.startTime !== null, {
    message: 'Add a start time before an end time.',
    path: ['endTime'],
  });

type EventInput = z.infer<typeof eventInputSchema>;

const EVENT_INCLUDE = {
  createdBy: { select: { fullName: true } },
} as const satisfies Prisma.EventInclude;

type EventWithCreator = Prisma.EventGetPayload<{ include: typeof EVENT_INCLUDE }>;

/** The frontend's StaffEvent (src/types/events.ts). */
function toEventResponse(event: EventWithCreator) {
  return {
    id: event.id,
    title: event.title,
    description: event.description,
    category: event.category,
    startDate: formatCalendarDate(event.startDate),
    endDate: formatOptionalCalendarDate(event.endDate),
    startTime: event.startTime,
    endTime: event.endTime,
    venue: event.venue,
    imageUrl: event.imageUrl,
    isPublished: event.isPublished,
    createdBy: event.createdBy.fullName,
    updatedAt: event.updatedAt.toISOString(),
  };
}

function toEventData(input: EventInput) {
  return {
    title: input.title,
    description: input.description,
    category: input.category,
    startDate: toCalendarDate(input.startDate),
    endDate: input.endDate === null ? null : toCalendarDate(input.endDate),
    startTime: input.startTime,
    endTime: input.endTime,
    venue: input.venue,
    imageUrl: input.imageUrl,
    isPublished: input.isPublished,
  };
}

const EVENT_NOT_FOUND = 'This event no longer exists.';

type EventsRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  fileStorage: FileStorage;
};

/**
 * Church events (PRD 5.7). Only the Pastor and the Secretary manage them; a
 * draft (not published) never reaches the public website.
 */
export function createEventsRouter(dependencies: EventsRouterDependencies): Router {
  const { database, authenticate, fileStorage } = dependencies;
  const router = Router();
  const canManageEvents = [authenticate, requirePermission('events.manage')];

  router.get('/events', ...canManageEvents, async (_request, response) => {
    const events = await database.event.findMany({
      include: EVENT_INCLUDE,
      orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
    });
    response.json(events.map(toEventResponse));
  });

  router.post('/events', ...canManageEvents, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const input = parseRequestInput(eventInputSchema, request.body);
    const event = await database.$transaction(async (transaction) => {
      const created = await transaction.event.create({
        data: { ...toEventData(input), createdById: actorId },
        include: EVENT_INCLUDE,
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.EVENT_CREATED,
        entityType: 'event',
        entityId: created.id,
        details: { title: created.title, isPublished: created.isPublished },
      });
      return created;
    });
    response.status(201).json(toEventResponse(event));
  });

  router.put('/events/:id', ...canManageEvents, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    const input = parseRequestInput(eventInputSchema, request.body);
    const { event, replacedImageUrl } = await database.$transaction(async (transaction) => {
      const existing = await transaction.event.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', EVENT_NOT_FOUND);
      }
      const updated = await transaction.event.update({
        where: { id },
        data: toEventData(input),
        include: EVENT_INCLUDE,
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.EVENT_UPDATED,
        entityType: 'event',
        entityId: id,
        details: { title: updated.title, isPublished: updated.isPublished },
      });
      return {
        event: updated,
        replacedImageUrl: existing.imageUrl === updated.imageUrl ? null : existing.imageUrl,
      };
    });
    if (replacedImageUrl !== null) {
      await fileStorage.remove(replacedImageUrl);
    }
    response.json(toEventResponse(event));
  });

  router.delete('/events/:id', ...canManageEvents, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    const removed = await database.$transaction(async (transaction) => {
      const existing = await transaction.event.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', EVENT_NOT_FOUND);
      }
      await transaction.event.delete({ where: { id } });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.EVENT_DELETED,
        entityType: 'event',
        entityId: id,
        details: { title: existing.title },
      });
      return existing;
    });
    if (removed.imageUrl !== null) {
      await fileStorage.remove(removed.imageUrl);
    }
    response.status(204).end();
  });

  return router;
}
