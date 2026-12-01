import { createHash, randomBytes } from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';

// The "stay signed in" cookie. The frontend keeps its access token in memory
// only, so a page reload loses it; this cookie lets the app quietly ask for a
// new one. JavaScript cannot read it (httpOnly), other sites cannot send it
// (SameSite=Strict), and it only travels to the auth routes (path).
export const REFRESH_COOKIE_NAME = 'lc_refresh';
const REFRESH_COOKIE_PATH = '/api/auth';
const REFRESH_TOKEN_BYTES = 32;

export function generateRefreshToken(): string {
  return randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
}

/** Plain SHA-256 is enough: the token is 256 random bits, so there is nothing to guess. */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// Clearing a cookie only works with the same attributes it was set with.
function cookieOptions(secureCookies: boolean): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    // Browsers drop Secure cookies on plain http://localhost, so it is on in production only.
    secure: secureCookies,
    path: REFRESH_COOKIE_PATH,
  };
}

export function setRefreshCookie(
  response: Response,
  token: string,
  expiresAt: Date,
  secureCookies: boolean,
): void {
  response.cookie(REFRESH_COOKIE_NAME, token, {
    ...cookieOptions(secureCookies),
    expires: expiresAt,
  });
}

export function clearRefreshCookie(response: Response, secureCookies: boolean): void {
  response.clearCookie(REFRESH_COOKIE_NAME, cookieOptions(secureCookies));
}

/** Reads the cookie straight from the header, so no cookie-parsing middleware is needed. */
export function readRefreshCookie(request: Request): string | null {
  const header = request.headers.cookie;
  if (header === undefined) {
    return null;
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) {
      continue;
    }
    if (part.slice(0, separator).trim() === REFRESH_COOKIE_NAME) {
      const value = part.slice(separator + 1).trim();
      return value.length > 0 ? decodeURIComponent(value) : null;
    }
  }
  return null;
}
