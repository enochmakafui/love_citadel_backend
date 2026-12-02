import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AuditAction } from '../../generated/prisma/enums.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http/errors.js';
import { driveImageLinkSchema, idParamsSchema, optionalText } from '../../http/input-schemas.js';
import { buildPage, pageQuerySchema, toSkipTake } from '../../http/pagination.js';
import { parseRequestInput } from '../../http/validation.js';
import type { Database } from '../../lib/database.js';
import { buildDriveThumbnailUrl, parseDriveFileId } from '../../lib/google-drive-link.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';

const photoDetailsSchema = z.object({
  caption: optionalText(200),
  album: optionalText(80),
  isPublished: z.boolean(),
});

// The staff member pastes the Google Drive share link of the photo; the
// small version for the grid is worked out from it, not asked for.
const newPhotoSchema = photoDetailsSchema.extend({
  imageUrl: driveImageLinkSchema.refine((url) => url !== null, {
    message: 'Paste the Google Drive share link of the photo.',
  }),
});

function thumbnailFor(imageUrl: string): string {
  const fileId = parseDriveFileId(imageUrl);
  if (fileId === null) {
    throw new AppError('validation_failed', 'Paste the Google Drive share link of the photo.');
  }
  return buildDriveThumbnailUrl(fileId);
}

const listQuerySchema = pageQuerySchema.extend({
  album: z.string().trim().max(80).optional(),
});

type GalleryPhotoWithUploader = Prisma.GalleryPhotoGetPayload<{
  include: { uploadedBy: { select: { fullName: true } } };
}>;

/** The frontend's StaffGalleryPhoto (src/types/gallery.ts). */
function toPhotoResponse(photo: GalleryPhotoWithUploader) {
  return {
    id: photo.id,
    imageUrl: photo.imageUrl,
    thumbnailUrl: photo.thumbnailUrl,
    caption: photo.caption,
    album: photo.album,
    isPublished: photo.isPublished,
    uploadedBy: photo.uploadedBy.fullName,
    createdAt: photo.createdAt.toISOString(),
  };
}

const PHOTO_INCLUDE = { uploadedBy: { select: { fullName: true } } } as const;
const PHOTO_NOT_FOUND = 'This photo no longer exists.';

type GalleryRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
};

/** The photo gallery (PRD 5.9): photos only, managed by the Media Head. */
export function createGalleryRouter(dependencies: GalleryRouterDependencies): Router {
  const { database, authenticate } = dependencies;
  const router = Router();
  const canManageGallery = [authenticate, requirePermission('gallery.manage')];

  router.get('/gallery', ...canManageGallery, async (request, response) => {
    const query = parseRequestInput(listQuerySchema, request.query);
    const where: Prisma.GalleryPhotoWhereInput =
      query.album === undefined || query.album === '' ? {} : { album: query.album };
    const [photos, totalElements] = await Promise.all([
      database.galleryPhoto.findMany({
        where,
        include: PHOTO_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(query),
      }),
      database.galleryPhoto.count({ where }),
    ]);
    response.json(buildPage(photos.map(toPhotoResponse), totalElements, query));
  });

  router.get('/gallery/albums', ...canManageGallery, async (_request, response) => {
    const albums = await database.galleryPhoto.findMany({
      where: { album: { not: null } },
      distinct: ['album'],
      select: { album: true },
      orderBy: { album: 'asc' },
    });
    response.json(albums.flatMap((row) => (row.album === null ? [] : [row.album])));
  });

  router.post('/gallery', ...canManageGallery, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const input = parseRequestInput(newPhotoSchema, request.body);
    const photo = await database.$transaction(async (transaction) => {
      const created = await transaction.galleryPhoto.create({
        data: {
          imageUrl: input.imageUrl,
          thumbnailUrl: thumbnailFor(input.imageUrl),
          caption: input.caption,
          album: input.album,
          isPublished: input.isPublished,
          uploadedById: actorId,
        },
        include: PHOTO_INCLUDE,
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.GALLERY_PHOTO_UPLOADED,
        entityType: 'gallery_photo',
        entityId: created.id,
        details: { album: created.album, isPublished: created.isPublished },
      });
      return created;
    });
    response.status(201).json(toPhotoResponse(photo));
  });

  router.put('/gallery/:id', ...canManageGallery, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    const input = parseRequestInput(photoDetailsSchema, request.body);
    const photo = await database.$transaction(async (transaction) => {
      const existing = await transaction.galleryPhoto.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', PHOTO_NOT_FOUND);
      }
      const updated = await transaction.galleryPhoto.update({
        where: { id },
        data: input,
        include: PHOTO_INCLUDE,
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.GALLERY_PHOTO_UPDATED,
        entityType: 'gallery_photo',
        entityId: id,
        details: { album: updated.album, isPublished: updated.isPublished },
      });
      return updated;
    });
    response.json(toPhotoResponse(photo));
  });

  router.delete('/gallery/:id', ...canManageGallery, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    await database.$transaction(async (transaction) => {
      const existing = await transaction.galleryPhoto.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', PHOTO_NOT_FOUND);
      }
      await transaction.galleryPhoto.delete({ where: { id } });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.GALLERY_PHOTO_DELETED,
        entityType: 'gallery_photo',
        entityId: id,
        details: { album: existing.album },
      });
    });
    response.status(204).end();
  });

  return router;
}
