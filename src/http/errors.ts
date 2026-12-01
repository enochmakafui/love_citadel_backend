export const ERROR_CODES = {
  validation_failed: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
  service_unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/**
 * The only error body shape the API ever returns. Flat, because the frontend
 * reads `message` straight off the body (`error.message || 'Login Failed'`).
 */
export type ErrorResponseBody = {
  code: ErrorCode;
  message: string;
  details?: unknown;
};

/**
 * Thrown anywhere in request handling; the error middleware turns it into an
 * ErrorResponseBody with the matching HTTP status. Messages are shown to
 * people, so they must never contain secrets or internal details.
 */
export class AppError extends Error {
  readonly statusCode: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = ERROR_CODES[code];
  }
}

export function buildErrorResponseBody(
  code: ErrorCode,
  message: string,
  details?: unknown,
): ErrorResponseBody {
  if (details === undefined) {
    return { code, message };
  }
  return { code, message, details };
}
