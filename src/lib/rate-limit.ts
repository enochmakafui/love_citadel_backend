import { rateLimit } from 'express-rate-limit';
import type { RequestHandler } from 'express';
import { AppError } from '../http/errors.js';

export type RateLimit = {
  // how many requests one IP address may make in the window
  limit: number;
  windowMilliseconds: number;
};

/** Per-IP limit. Going over it answers 429 in the API's usual error shape. */
export function createRateLimiter(rateLimitSettings: RateLimit, message: string): RequestHandler {
  return rateLimit({
    windowMs: rateLimitSettings.windowMilliseconds,
    limit: rateLimitSettings.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: () => {
      throw new AppError('rate_limited', message);
    },
  });
}
