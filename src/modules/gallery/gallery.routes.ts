import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AuditAction } from '../../generated/prisma/enums.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http/errors.js';
import { driveImageLinkSchema, idParamsSchema, optionalText } from '../../http/input-schemas.js';
import { buildPage, pageQuerySchema, toSkipTake } from '../../http/pagination.js';
import { parseRequestInput } from '../../http/validation.js';
import type { Database } from '../../lib/database.js';
import { DriveFolderError, listFolderPictures } from '../../lib/google-drive-folder.js';
import {
  buildDriveImageUrl,
  buildDriveThumbnailUrl,
  parseDriveFileId,
  parseDriveFolderId,
} from '../../lib/google-drive-link.js';
import { createRateLimiter, type RateLimit } from '../../lib/rate-limit.js';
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

// Checking a folder and importing it are two requests, so this allows several tries.
const FOLDER_IMPORT_LIMIT: RateLimit = { limit: 10, windowMilliseconds: 60 * 60 * 1000 };

const importFolderSchema = photoDetailsSchema.extend({
  folderUrl: z.string().trim().min(1, { message: 'Paste the Google Drive folder link.' }),
  // false only checks the folder and saves nothing
  confirm: z.boolean(),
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
  // undefined: importing a whole folder is not set up
  driveApiKey: string | undefined;
};

/** The photo gallery (PRD 5.9): photos only, managed by the Media Head. */
export function createGalleryRouter(dependencies: GalleryRouterDependencies): Router {
  const { database, authenticate, driveApiKey } = dependencies;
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

  // Preview first (confirm: false), then import (confirm: true). Importing the
  // same folder twice skips photos that are already in the gallery.
  router.post(
    '/gallery/import-folder',
    ...canManageGallery,
    createRateLimiter(FOLDER_IMPORT_LIMIT, 'Too many folder imports. Please wait a while.'),
    async (request, response) => {
      const actorId = getAuthentication(request).userId;
      const input = parseRequestInput(importFolderSchema, request.body);
      if (driveApiKey === undefined) {
        throw new AppError(
          'service_unavailable',
          'Importing a whole folder is not set up yet. Paste the photo links one by one for now.',
        );
      }
      const folderId = parseDriveFolderId(input.folderUrl);
      if (folderId === null) {
        throw new AppError(
          'validation_failed',
          parseDriveFileId(input.folderUrl) === null
            ? 'Paste the Google Drive link of the folder that holds the photos.'
            : 'That is a link to one file. Paste the link of the folder that holds the photos.',
        );
      }

      const folder = await listFolderPictures(folderId, driveApiKey).catch((error: unknown) => {
        if (error instanceof DriveFolderError && error.reason === 'not_visible') {
          throw new AppError(
            'not_found',
            'We could not open that folder. Open it in Google Drive, choose Share, set General access to "Anyone with the link", and try again.',
          );
        }
        throw new AppError(
          'service_unavailable',
          'Google Drive did not answer. Try again in a few minutes.',
        );
      });
      if (folder.pictures.length === 0) {
        throw new AppError(
          'validation_failed',
          'That folder has no pictures in it (only JPG, PNG, WebP and GIF files directly inside the folder are imported, not sub-folders).',
        );
      }

      const existing = await database.galleryPhoto.findMany({
        where: {
          imageUrl: { in: folder.pictures.map((picture) => buildDriveImageUrl(picture.id)) },
        },
        select: { imageUrl: true },
      });
      const alreadyAdded = new Set(existing.map((photo) => photo.imageUrl));
      const fresh = folder.pictures.filter(
        (picture) => !alreadyAdded.has(buildDriveImageUrl(picture.id)),
      );

      if (input.confirm && fresh.length > 0) {
        await database.$transaction(async (transaction) => {
          await transaction.galleryPhoto.createMany({
            data: fresh.map((picture) => ({
              imageUrl: buildDriveImageUrl(picture.id),
              thumbnailUrl: buildDriveThumbnailUrl(picture.id),
              caption: input.caption,
              album: input.album,
              isPublished: input.isPublished,
              uploadedById: actorId,
            })),
          });
          await recordAuditEntry(transaction, {
            actorId,
            action: AuditAction.GALLERY_PHOTOS_IMPORTED,
            entityType: 'gallery_import',
            entityId: actorId,
            details: { album: input.album, created: fresh.length },
          });
        });
      }
      response.json({
        found: folder.pictures.length,
        newCount: fresh.length,
        alreadyAddedCount: alreadyAdded.size,
        truncated: folder.truncated,
        sampleNames: fresh.slice(0, 5).map((picture) => picture.name),
        createdCount: input.confirm ? fresh.length : 0,
      });
    },
  );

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
