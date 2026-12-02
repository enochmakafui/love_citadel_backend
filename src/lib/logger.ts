import { pino, type Logger } from 'pino';
import type { Environment } from '../config/environment.js';

// Passwords, tokens and set-password links are censored before they reach a
// log line, whatever object they are nested in. Prayer requests are private
// (PRD 4.1.7), so their text is censored too.
const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.currentPassword',
  '*.newPassword',
  '*.accessToken',
  '*.token',
  '*.request',
];

/** Exported so a test can prove each secret path is censored. */
export const LOG_REDACTION = { paths: REDACTED_PATHS, censor: '[redacted]' };

export function createLogger(environment: Pick<Environment, 'NODE_ENV' | 'LOG_LEVEL'>): Logger {
  return pino({
    level: environment.LOG_LEVEL,
    redact: LOG_REDACTION,
    ...(environment.NODE_ENV === 'development'
      ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
      : {}),
  });
}
