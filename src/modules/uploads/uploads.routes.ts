import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../../http/errors.js';
import { parseRequestInput } from '../../http/validation.js';
import {
  detectFileKind,
  UPLOAD_FOLDERS,
  type FileStorage,
  type StoredFileKind,
  type UploadFolder,
} from '../../lib/file-storage.js';
import { requirePermission } from '../auth/authentication.js';
import type { Permission } from '../auth/permissions.js';

// The browser shrinks photos before sending them, so real uploads are far
// smaller; this only stops someone filling the disk.
const MAXIMUM_UPLOAD_BYTES = 8 * 1024 * 1024;

const uploadQuerySchema = z.object({ folder: z.enum(UPLOAD_FOLDERS) });

// Who may upload into each folder: the same people who manage that content.
const PERMISSION_BY_FOLDER: Record<UploadFolder, Permission> = {
  gallery: 'gallery.manage',
  receipts: 'finance.record',
  events: 'events.manage',
  announcements: 'announcements.manage',
};

// Receipts may be a scanned PDF; everything else is shown as a picture.
const KINDS_BY_FOLDER: Record<UploadFolder, readonly StoredFileKind[]> = {
  gallery: ['jpeg', 'png', 'webp'],
  receipts: ['jpeg', 'png', 'webp', 'pdf'],
  events: ['jpeg', 'png', 'webp'],
  announcements: ['jpeg', 'png', 'webp'],
};

type UploadsRouterDependencies = {
  authenticate: RequestHandler;
  fileStorage: FileStorage;
};

/**
 * `POST /uploads?folder=gallery` with the file itself as the body. Answers
 * `{ url }`, which the caller then saves on its record (a gallery photo, a
 * finance entry...). Two steps keep every record route plain JSON.
 */
export function createUploadsRouter(dependencies: UploadsRouterDependencies): Router {
  const { authenticate, fileStorage } = dependencies;
  const router = Router();

  router.post(
    '/uploads',
    authenticate,
    (request, response, next) => {
      const { folder } = parseRequestInput(uploadQuerySchema, request.query);
      requirePermission(PERMISSION_BY_FOLDER[folder])(request, response, next);
    },
    express.raw({ type: () => true, limit: MAXIMUM_UPLOAD_BYTES }),
    async (request, response) => {
      const { folder } = parseRequestInput(uploadQuerySchema, request.query);
      const body: unknown = request.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        throw new AppError('validation_failed', 'Choose a file to upload.');
      }
      const kind = detectFileKind(body);
      if (kind === null || !KINDS_BY_FOLDER[folder].includes(kind)) {
        throw new AppError(
          'validation_failed',
          folder === 'receipts'
            ? 'Upload a photo (JPEG, PNG or WebP) or a PDF.'
            : 'Upload a photo (JPEG, PNG or WebP).',
        );
      }
      const url = await fileStorage.save({ bytes: body, kind, folder });
      response.status(201).json({ url });
    },
  );

  return router;
}
