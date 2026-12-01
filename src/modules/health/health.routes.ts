import { Router } from 'express';
import type { Logger } from 'pino';
import { buildErrorResponseBody } from '../../http/errors.js';
import type { Database } from '../../lib/database.js';

/** Used by the host's health check, so it reports unhealthy when the database is unreachable. */
export function createHealthRouter(database: Database, logger: Logger): Router {
  const router = Router();

  router.get('/health', async (_request, response) => {
    try {
      await database.$queryRaw`SELECT 1`;
    } catch (error) {
      logger.error({ err: error }, 'Health check could not reach the database');
      response
        .status(503)
        .json(buildErrorResponseBody('service_unavailable', 'The database is unreachable.'));
      return;
    }
    response.json({ status: 'ok' });
  });

  return router;
}
