import cors from 'cors';
import express, { Router, type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Environment } from './config/environment.js';
import { createErrorHandler, notFoundHandler } from './http/middleware/error-handler.js';
import type { Database } from './lib/database.js';
import { FILES_URL_PREFIX, type FileStorage } from './lib/file-storage.js';
import { createAnnouncementsRouter } from './modules/announcements/announcements.routes.js';
import { createAttendanceRouter } from './modules/attendance/attendance.routes.js';
import { createAuditLogsRouter } from './modules/audit/audit-logs.routes.js';
import {
  createAuthRouter,
  DEFAULT_AUTH_RATE_LIMITS,
  type AuthRateLimits,
} from './modules/auth/auth.routes.js';
import { createAuthenticate } from './modules/auth/authentication.js';
import type { PasswordSetupLinkSender } from './modules/auth/password-setup.js';
import { createDepartmentsRouter } from './modules/departments/departments.routes.js';
import { createEventsRouter } from './modules/events/events.routes.js';
import { createFinanceRouter } from './modules/finance/finance.routes.js';
import { createGalleryRouter } from './modules/gallery/gallery.routes.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { createMemberImportRouter } from './modules/members/member-import.routes.js';
import { createMembersRouter } from './modules/members/members.routes.js';
import { createPrayerRequestsRouter } from './modules/prayer-requests/prayer-requests.routes.js';
import {
  createPublicRouter,
  DEFAULT_PUBLIC_FORM_RATE_LIMIT,
  type PublicFormRateLimit,
} from './modules/public/public.routes.js';
import { createDashboardRouter } from './modules/reports/dashboard.routes.js';
import { createReportsRouter } from './modules/reports/reports.routes.js';
import { createSermonsRouter } from './modules/sermons/sermons.routes.js';
import { createUploadsRouter } from './modules/uploads/uploads.routes.js';
import { createUsersRouter } from './modules/users/users.routes.js';

const JSON_BODY_LIMIT = '100kb';

// The frontend calls '/api/...' and its proxy forwards the path unchanged.
const API_PREFIX = '/api';

export type AppDependencies = {
  environment: Pick<
    Environment,
    'NODE_ENV' | 'CORS_ALLOWED_ORIGINS' | 'TRUST_PROXY_HOPS' | 'JWT_ACCESS_SECRET' | 'FRONTEND_URL'
  >;
  database: Database;
  logger: Logger;
  passwordSetupLinkSender: PasswordSetupLinkSender;
  fileStorage: FileStorage;
  // The local folder behind fileStorage, served read-only at /api/files.
  uploadsDirectory: string;
  // Injectable so tests can move time forward; the server passes the real clock.
  currentTime?: () => Date;
  authRateLimits?: AuthRateLimits;
  publicFormRateLimit?: PublicFormRateLimit;
};

/** Builds the Express app without listening, so tests can drive it with supertest. */
export function createApp(dependencies: AppDependencies): Express {
  const { environment, database, logger, fileStorage } = dependencies;
  const currentTime = dependencies.currentTime ?? (() => new Date());
  const authenticate = createAuthenticate({
    database,
    accessTokenSecret: environment.JWT_ACCESS_SECRET,
    currentTime,
  });
  const app = express();

  app.set('trust proxy', environment.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');

  app.use(pinoHttp({ logger }));
  app.use(helmet());
  app.use(cors({ origin: environment.CORS_ALLOWED_ORIGINS }));
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  app.use(createHealthRouter(database, logger));

  // Uploaded files have random names and never change, so browsers may keep
  // them for a year. Mounted before the JSON API and never lists folders.
  app.use(
    FILES_URL_PREFIX,
    express.static(dependencies.uploadsDirectory, {
      immutable: true,
      maxAge: '365d',
      index: false,
      dotfiles: 'deny',
      fallthrough: true,
    }),
  );

  const api = Router();
  api.use(
    createPublicRouter({
      database,
      currentTime,
      formRateLimit: dependencies.publicFormRateLimit ?? DEFAULT_PUBLIC_FORM_RATE_LIMIT,
    }),
  );
  api.use(
    createAuthRouter({
      database,
      accessTokenSecret: environment.JWT_ACCESS_SECRET,
      authenticate,
      currentTime,
      rateLimits: dependencies.authRateLimits ?? DEFAULT_AUTH_RATE_LIMITS,
      secureCookies: environment.NODE_ENV === 'production',
    }),
  );
  api.use(
    createUsersRouter({
      database,
      authenticate,
      passwordSetupLinkSender: dependencies.passwordSetupLinkSender,
      frontendUrl: environment.FRONTEND_URL,
      currentTime,
    }),
  );
  // Before the members router, so '/members/import' is not read as a member id.
  api.use(createMemberImportRouter({ database, authenticate }));
  api.use(createMembersRouter({ database, authenticate }));
  api.use(createDepartmentsRouter({ database, authenticate }));
  api.use(createAttendanceRouter({ database, authenticate, currentTime }));
  api.use(createDashboardRouter({ database, authenticate, currentTime }));
  api.use(createReportsRouter({ database, authenticate, currentTime }));
  api.use(createAuditLogsRouter({ database, authenticate }));
  api.use(createUploadsRouter({ authenticate, fileStorage }));
  api.use(createEventsRouter({ database, authenticate, fileStorage }));
  api.use(createAnnouncementsRouter({ database, authenticate, fileStorage, currentTime }));
  api.use(createFinanceRouter({ database, authenticate, currentTime }));
  api.use(createSermonsRouter({ database, authenticate }));
  api.use(createGalleryRouter({ database, authenticate, fileStorage }));
  api.use(createPrayerRequestsRouter({ database, authenticate, currentTime }));
  app.use(API_PREFIX, api);

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
