import { createHash, randomBytes } from 'node:crypto';
import type { Logger } from 'pino';
import type { NodeEnvironment } from '../../config/environment.js';

// A new staff member has three days to open their link.
export const PASSWORD_SETUP_LIFETIME_MILLISECONDS = 3 * 24 * 60 * 60 * 1000;
const PASSWORD_SETUP_TOKEN_BYTES = 32;

export function generatePasswordSetupToken(): string {
  return randomBytes(PASSWORD_SETUP_TOKEN_BYTES).toString('base64url');
}

/** Plain SHA-256 is enough: the token is 256 random bits, so there is nothing to guess. */
export function hashPasswordSetupToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function buildPasswordSetupLink(frontendUrl: string, token: string): string {
  const link = new URL('/set-password', frontendUrl);
  link.searchParams.set('token', token);
  return link.toString();
}

export type PasswordSetupDelivery = {
  email: string;
  fullName: string;
  link: string;
};

/** Delivers a set-password link to a new staff member. */
export type PasswordSetupLinkSender = {
  send(delivery: PasswordSetupDelivery): Promise<void>;
};

/**
 * No email provider is chosen yet (an open decision). Until one is, outside
 * production the link is printed to the server console so the developer can
 * pass it on; in production it is NOT printed, because logs are not a safe
 * place for a working link, and the person who created the account is told
 * to ask the developer to set up email.
 */
export function createPasswordSetupLinkSender(
  nodeEnvironment: NodeEnvironment,
  logger: Logger,
): PasswordSetupLinkSender {
  return {
    send(delivery) {
      if (nodeEnvironment === 'production') {
        logger.warn(
          { email: delivery.email },
          'No email provider is set up: the set-password link could not be sent',
        );
      } else {
        // `link` is not a redacted log path on purpose: this is how the
        // developer receives it locally.
        logger.info({ email: delivery.email, link: delivery.link }, 'Set-password link');
      }
      return Promise.resolve();
    },
  };
}
