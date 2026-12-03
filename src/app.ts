import cors from 'cors';
import express, { Router, type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Environment } from './config/environment.js';
import { createErrorHandler, notFoundHandler } from './http/middleware/error-handler.js';
import type { Database } from './lib/database.js';
import { createAnnouncementsRouter } from './modules/announcements/announcements.routes.js';
import { createAttendanceRouter } from './modules/attendance/attendance.routes.js';
import { createAuditLogsRouter } from './modules/audit/audit-logs.routes.js';
import {
  createAuthRouter,
  DEFAULT_AUTH_RATE_LIMITS,
  type AuthRateLimits,
} from './modules/auth/auth.routes.js';
import {
  DEFAULT_CHECK_IN_RATE_LIMIT,
  type CheckInRateLimit,
} from './modules/check-in/check-in-rate-limit.js';
import {
  createAuthenticate,
  createAuthenticateAllowingPasswordChange,
} from './modules/auth/authentication.js';
import type { PasswordSetupLinkSender } from './modules/auth/password-setup.js';
import { createCheckInRouter } from './modules/check-in/check-in.routes.js';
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
import { createTestimoniesRouter } from './modules/testimonies/testimonies.routes.js';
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
  // Injectable so tests can move time forward; the server passes the real clock.
  currentTime?: () => Date;
  authRateLimits?: AuthRateLimits;
  publicFormRateLimit?: PublicFormRateLimit;
  checkInRateLimit?: CheckInRateLimit;
};

/** Builds the Express app without listening, so tests can drive it with supertest. */
export function createApp(dependencies: AppDependencies): Express {
  const { environment, database, logger } = dependencies;
  const currentTime = dependencies.currentTime ?? (() => new Date());
  const authenticationDependencies = {
    database,
    accessTokenSecret: environment.JWT_ACCESS_SECRET,
    currentTime,
  };
  const authenticate = createAuthenticate(authenticationDependencies);
  const authenticateAllowingPasswordChange = createAuthenticateAllowingPasswordChange(
    authenticationDependencies,
  );
  const app = express();

  app.set('trust proxy', environment.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');

  app.use(pinoHttp({ logger }));
  app.use(helmet());
  app.use(cors({ origin: environment.CORS_ALLOWED_ORIGINS }));
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  app.use(createHealthRouter(database, logger));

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
      authenticateAllowingPasswordChange,
      currentTime,
      rateLimits: dependencies.authRateLimits ?? DEFAULT_AUTH_RATE_LIMITS,
      secureCookies: environment.NODE_ENV === 'production',
    }),
  );
  api.use(
    createUsersRouter({
      database,
      authenticate,
      currentTime,
    }),
  );
  // Before the members router, so '/members/import' is not read as a member id.
  api.use(createMemberImportRouter({ database, authenticate }));
  api.use(createMembersRouter({ database, authenticate }));
  api.use(createDepartmentsRouter({ database, authenticate }));
  api.use(createAttendanceRouter({ database, authenticate, currentTime }));
  api.use(
    createCheckInRouter({
      database,
      authenticate,
      currentTime,
      frontendUrl: environment.FRONTEND_URL,
      publicRateLimit: dependencies.checkInRateLimit ?? DEFAULT_CHECK_IN_RATE_LIMIT,
    }),
  );
  api.use(createDashboardRouter({ database, authenticate, currentTime }));
  api.use(createReportsRouter({ database, authenticate, currentTime }));
  api.use(createAuditLogsRouter({ database, authenticate }));
  api.use(createEventsRouter({ database, authenticate }));
  api.use(createAnnouncementsRouter({ database, authenticate, currentTime }));
  api.use(createFinanceRouter({ database, authenticate, currentTime }));
  api.use(createSermonsRouter({ database, authenticate }));
  api.use(createGalleryRouter({ database, authenticate }));
  api.use(createPrayerRequestsRouter({ database, authenticate, currentTime }));
  api.use(createTestimoniesRouter({ database, authenticate, currentTime }));
  app.use(API_PREFIX, api);

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
