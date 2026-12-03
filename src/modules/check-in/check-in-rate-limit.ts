import type { RateLimit } from '../../lib/rate-limit.js';

export type CheckInRateLimit = RateLimit;

// The whole congregation may share the church Wi-Fi or one mobile network
// address, so this is far higher than for the other public forms.
export const DEFAULT_CHECK_IN_RATE_LIMIT: CheckInRateLimit = {
  limit: 600,
  windowMilliseconds: 15 * 60 * 1000,
};
