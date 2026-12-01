import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditAction } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { idParamsSchema, storedFileUrlSchema } from '../../http/input-schemas.js';
import { parseRequestInput } from '../../http/validation.js';
import type { Database } from '../../lib/database.js';
import type { FileStorage } from '../../lib/file-storage.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';

const announcementInputSchema = z.object({
  title: z.string().trim().min(2).max(150),
  content: z.string().trim().min(2).max(4000),
  imageUrl: storedFileUrlSchema,
  // Internal announcements are for staff and members only, never the website.
  isPublic: z.boolean(),
  isPublished: z.boolean(),
});

const ANNOUNCEMENT_INCLUDE = {
  createdBy: { select: { fullName: true } },
} as const satisfies Prisma.AnnouncementInclude;

type AnnouncementWithCreator = Prisma.AnnouncementGetPayload<{
  include: typeof ANNOUNCEMENT_INCLUDE;
}>;

/** The frontend's StaffAnnouncement (src/types/announcements.ts). */
function toAnnouncementResponse(announcement: AnnouncementWithCreator) {
  return {
    id: announcement.id,
    title: announcement.title,
    content: announcement.content,
    imageUrl: announcement.imageUrl,
    isPublic: announcement.isPublic,
    isPublished: announcement.publishedAt !== null,
    publishedAt: announcement.publishedAt?.toISOString() ?? null,
    createdBy: announcement.createdBy.fullName,
    updatedAt: announcement.updatedAt.toISOString(),
  };
}

/**
 * Publishing stamps the time once; editing a published announcement keeps
 * its original date, and unpublishing clears it.
 */
function publishedAtFor(isPublished: boolean, current: Date | null, now: Date): Date | null {
  if (!isPublished) {
    return null;
  }
  return current ?? now;
}

const ANNOUNCEMENT_NOT_FOUND = 'This announcement no longer exists.';

type AnnouncementsRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  fileStorage: FileStorage;
  currentTime: () => Date;
};

/**
 * Announcements (PRD 5.8). Only the Pastor and the Secretary publish them;
 * Department Leaders and the Media Head cannot. Sharing on WhatsApp is a
 * manual link built by the frontend: this API never sends messages.
 */
export function createAnnouncementsRouter(dependencies: AnnouncementsRouterDependencies): Router {
  const { database, authenticate, fileStorage, currentTime } = dependencies;
  const router = Router();
  const canManageAnnouncements = [authenticate, requirePermission('announcements.manage')];

  router.get('/announcements', ...canManageAnnouncements, async (_request, response) => {
    const announcements = await database.announcement.findMany({
      include: ANNOUNCEMENT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }],
    });
    response.json(announcements.map(toAnnouncementResponse));
  });

  router.post('/announcements', ...canManageAnnouncements, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const input = parseRequestInput(announcementInputSchema, request.body);
    const announcement = await database.$transaction(async (transaction) => {
      const created = await transaction.announcement.create({
        data: {
          title: input.title,
          content: input.content,
          imageUrl: input.imageUrl,
          isPublic: input.isPublic,
          publishedAt: publishedAtFor(input.isPublished, null, currentTime()),
          createdById: actorId,
        },
        include: ANNOUNCEMENT_INCLUDE,
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.ANNOUNCEMENT_CREATED,
        entityType: 'announcement',
        entityId: created.id,
        details: { title: created.title, isPublic: created.isPublic },
      });
      return created;
    });
    response.status(201).json(toAnnouncementResponse(announcement));
  });

  router.put('/announcements/:id', ...canManageAnnouncements, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    const input = parseRequestInput(announcementInputSchema, request.body);
    const { announcement, replacedImageUrl } = await database.$transaction(async (transaction) => {
      const existing = await transaction.announcement.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', ANNOUNCEMENT_NOT_FOUND);
      }
      const updated = await transaction.announcement.update({
        where: { id },
        data: {
          title: input.title,
          content: input.content,
          imageUrl: input.imageUrl,
          isPublic: input.isPublic,
          publishedAt: publishedAtFor(input.isPublished, existing.publishedAt, currentTime()),
        },
        include: ANNOUNCEMENT_INCLUDE,
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.ANNOUNCEMENT_UPDATED,
        entityType: 'announcement',
        entityId: id,
        details: { title: updated.title, isPublic: updated.isPublic },
      });
      return {
        announcement: updated,
        replacedImageUrl: existing.imageUrl === updated.imageUrl ? null : existing.imageUrl,
      };
    });
    if (replacedImageUrl !== null) {
      await fileStorage.remove(replacedImageUrl);
    }
    response.json(toAnnouncementResponse(announcement));
  });

  router.delete('/announcements/:id', ...canManageAnnouncements, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    const removed = await database.$transaction(async (transaction) => {
      const existing = await transaction.announcement.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', ANNOUNCEMENT_NOT_FOUND);
      }
      await transaction.announcement.delete({ where: { id } });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.ANNOUNCEMENT_DELETED,
        entityType: 'announcement',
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
