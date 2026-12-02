import { Writable } from 'node:stream';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { LOG_REDACTION } from '../src/lib/logger.js';

describe('log redaction', () => {
  it.each(['password', 'currentPassword', 'newPassword', 'passwordHash', 'accessToken', 'token'])(
    'censors %s',
    (field) => {
      const lines: string[] = [];
      const stream = new Writable({
        write(chunk: Buffer, _encoding, done) {
          lines.push(chunk.toString());
          done();
        },
      });
      const logger = pino({ redact: LOG_REDACTION }, stream);

      logger.info({ body: { [field]: 'super-secret-value' } }, 'request');

      expect(lines.join('')).not.toContain('super-secret-value');
    },
  );
});
