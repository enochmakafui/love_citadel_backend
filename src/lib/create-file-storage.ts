import type { Logger } from 'pino';
import type { Environment } from '../config/environment.js';
import {
  createLocalDiskStorage,
  createUnavailableStorage,
  type FileStorage,
} from './file-storage.js';
import { createGoogleDriveStorage } from './google-drive-storage.js';

type FileStorageEnvironment = Pick<
  Environment,
  | 'NODE_ENV'
  | 'UPLOADS_DIRECTORY'
  | 'GOOGLE_DRIVE_CLIENT_ID'
  | 'GOOGLE_DRIVE_CLIENT_SECRET'
  | 'GOOGLE_DRIVE_REFRESH_TOKEN'
>;

/**
 * Google Drive when it is set up. Otherwise local disk for development and
 * tests, and nothing in production: the host's disk is erased on every
 * deploy, so a file saved there would silently disappear.
 */
export function createFileStorage(
  environment: FileStorageEnvironment,
  logger: Logger,
): FileStorage {
  const clientId = environment.GOOGLE_DRIVE_CLIENT_ID;
  const clientSecret = environment.GOOGLE_DRIVE_CLIENT_SECRET;
  const refreshToken = environment.GOOGLE_DRIVE_REFRESH_TOKEN;
  if (clientId !== undefined && clientSecret !== undefined && refreshToken !== undefined) {
    return createGoogleDriveStorage({
      credentials: { clientId, clientSecret, refreshToken },
      logger,
    });
  }
  if (environment.NODE_ENV === 'production') {
    logger.warn('Google Drive is not set up: file uploads are switched off');
    return createUnavailableStorage();
  }
  return createLocalDiskStorage(environment.UPLOADS_DIRECTORY);
}
