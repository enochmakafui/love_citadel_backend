import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AuditAction, SermonPlatform } from '../../generated/prisma/enums.js';
import type { Sermon } from '../../generated/prisma/client.js';
import { AppError } from '../../http/errors.js';
import { idParamsSchema, optionalText } from '../../http/input-schemas.js';
import { parseRequestInput } from '../../http/validation.js';
import { calendarDateSchema, formatCalendarDate, toCalendarDate } from '../../lib/calendar-date.js';
import type { Database } from '../../lib/database.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);
const FACEBOOK_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'fb.watch',
]);

/** Sermons are links only (PRD 4.1.5): the platform comes from the address. */
function platformOf(url: string): SermonPlatform | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') {
    return null;
  }
  if (YOUTUBE_HOSTS.has(parsed.hostname)) {
    return SermonPlatform.YOUTUBE;
  }
  if (FACEBOOK_HOSTS.has(parsed.hostname)) {
    return SermonPlatform.FACEBOOK;
  }
  return null;
}

const sermonInputSchema = z.object({
  title: z.string().trim().min(2).max(150),
  preacher: optionalText(120),
  preachedOn: calendarDateSchema,
  url: z
    .string()
    .trim()
    .max(500)
    .refine((url) => platformOf(url) !== null, {
      message: 'Paste a YouTube or Facebook link starting with https://',
    }),
  isLivestream: z.boolean(),
  isPublished: z.boolean(),
});

type SermonInput = z.infer<typeof sermonInputSchema>;

function toSermonData(input: SermonInput) {
  const platform = platformOf(input.url);
  if (platform === null) {
    throw new AppError('validation_failed', 'Paste a YouTube or Facebook link.');
  }
  return {
    title: input.title,
    preacher: input.preacher,
    preachedOn: toCalendarDate(input.preachedOn),
    platform,
    url: input.url,
    isLivestream: input.isLivestream,
    isPublished: input.isPublished,
  };
}

/** The frontend's StaffSermon (src/types/siteContent.ts). */
function toSermonResponse(sermon: Sermon) {
  return {
    id: sermon.id,
    title: sermon.title,
    preacher: sermon.preacher,
    preachedOn: formatCalendarDate(sermon.preachedOn),
    platform: sermon.platform,
    url: sermon.url,
    isLivestream: sermon.isLivestream,
    isPublished: sermon.isPublished,
  };
}

const SERMON_NOT_FOUND = 'This sermon no longer exists.';

type SermonsRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
};

/** Sermon links for the public website, managed under Website Content. */
export function createSermonsRouter(dependencies: SermonsRouterDependencies): Router {
  const { database, authenticate } = dependencies;
  const router = Router();
  const canManageContent = [authenticate, requirePermission('siteContent.manage')];

  router.get('/sermons', ...canManageContent, async (_request, response) => {
    const sermons = await database.sermon.findMany({
      orderBy: [{ preachedOn: 'desc' }, { createdAt: 'desc' }],
    });
    response.json(sermons.map(toSermonResponse));
  });

  router.post('/sermons', ...canManageContent, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const input = parseRequestInput(sermonInputSchema, request.body);
    const sermon = await database.$transaction(async (transaction) => {
      const created = await transaction.sermon.create({ data: toSermonData(input) });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.SERMON_CREATED,
        entityType: 'sermon',
        entityId: created.id,
        details: { title: created.title, isPublished: created.isPublished },
      });
      return created;
    });
    response.status(201).json(toSermonResponse(sermon));
  });

  router.put('/sermons/:id', ...canManageContent, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    const input = parseRequestInput(sermonInputSchema, request.body);
    const sermon = await database.$transaction(async (transaction) => {
      const existing = await transaction.sermon.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', SERMON_NOT_FOUND);
      }
      const updated = await transaction.sermon.update({ where: { id }, data: toSermonData(input) });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.SERMON_UPDATED,
        entityType: 'sermon',
        entityId: id,
        details: { title: updated.title, isPublished: updated.isPublished },
      });
      return updated;
    });
    response.json(toSermonResponse(sermon));
  });

  router.delete('/sermons/:id', ...canManageContent, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    await database.$transaction(async (transaction) => {
      const existing = await transaction.sermon.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', SERMON_NOT_FOUND);
      }
      await transaction.sermon.delete({ where: { id } });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.SERMON_DELETED,
        entityType: 'sermon',
        entityId: id,
        details: { title: existing.title },
      });
    });
    response.status(204).end();
  });

  return router;
}
