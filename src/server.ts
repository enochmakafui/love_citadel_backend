import { createApp } from './app.js';
import { parseEnvironment } from './config/environment.js';
import { createDatabase } from './lib/database.js';
import { createLocalDiskStorage } from './lib/file-storage.js';
import { createLogger } from './lib/logger.js';
import { createPasswordSetupLinkSender } from './modules/auth/password-setup.js';

const SHUTDOWN_TIMEOUT_MILLISECONDS = 10_000;

const environment = parseEnvironment(process.env);
const logger = createLogger(environment);
const database = createDatabase(environment.DATABASE_URL);
const app = createApp({
  environment,
  database,
  logger,
  passwordSetupLinkSender: createPasswordSetupLinkSender(environment.NODE_ENV, logger),
  fileStorage: createLocalDiskStorage(environment.UPLOADS_DIRECTORY),
  uploadsDirectory: environment.UPLOADS_DIRECTORY,
});

const server = app.listen(environment.PORT, () => {
  logger.info(
    { port: environment.PORT, nodeEnvironment: environment.NODE_ENV },
    'Server listening',
  );
});

// Stop accepting connections, let in-flight requests finish, then close the
// database pool. Force-exit if that takes too long so the host can restart us.
function shutDown(signal: NodeJS.Signals): void {
  logger.info({ signal }, 'Shutting down');
  const forcedExitTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MILLISECONDS);
  forcedExitTimer.unref();

  server.close((closeError) => {
    database
      .$disconnect()
      .catch((disconnectError: unknown) => {
        logger.error({ err: disconnectError }, 'Failed to disconnect from the database');
      })
      .finally(() => {
        process.exit(closeError === undefined ? 0 : 1);
      });
  });
}

process.on('SIGTERM', shutDown);
process.on('SIGINT', shutDown);
