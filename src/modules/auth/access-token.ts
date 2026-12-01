import { errors as joseErrors, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import { AppError } from '../../http/errors.js';

const ACCESS_TOKEN_ALGORITHM = 'HS256';
const ACCESS_TOKEN_ISSUER = 'love-citadel-api';
const ACCESS_TOKEN_AUDIENCE = 'love-citadel-api';

// One working day. The frontend keeps the token in memory only; after a
// reload it gets a new one through the refresh cookie (refresh-cookie.ts),
// but never past this lifetime: then staff sign in again.
export const SESSION_LIFETIME_SECONDS = 8 * 60 * 60;

export type AccessTokenClaims = {
  userId: string;
  sessionId: string;
};

const accessTokenPayloadSchema = z.object({
  sub: z.uuid(),
  sid: z.uuid(),
});

/** Seconds precision, because a JWT `exp` claim is whole seconds. */
export function getSessionExpiry(issuedAt: Date): Date {
  const issuedAtSeconds = Math.floor(issuedAt.getTime() / 1000);
  return new Date((issuedAtSeconds + SESSION_LIFETIME_SECONDS) * 1000);
}

function encodeSecret(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(
  claims: AccessTokenClaims,
  secret: string,
  issuedAt: Date,
): Promise<string> {
  return new SignJWT({ sid: claims.sessionId })
    .setProtectedHeader({ alg: ACCESS_TOKEN_ALGORITHM })
    .setSubject(claims.userId)
    .setIssuer(ACCESS_TOKEN_ISSUER)
    .setAudience(ACCESS_TOKEN_AUDIENCE)
    .setIssuedAt(Math.floor(issuedAt.getTime() / 1000))
    .setExpirationTime(getSessionExpiry(issuedAt))
    .sign(encodeSecret(secret));
}

/**
 * Verifies signature, issuer, audience and expiry. Any failure is the same
 * 401, so the response never hints at which check failed.
 */
export async function verifyAccessToken(
  token: string,
  secret: string,
  currentTime: Date,
): Promise<AccessTokenClaims> {
  try {
    const { payload } = await jwtVerify(token, encodeSecret(secret), {
      algorithms: [ACCESS_TOKEN_ALGORITHM],
      issuer: ACCESS_TOKEN_ISSUER,
      audience: ACCESS_TOKEN_AUDIENCE,
      currentDate: currentTime,
    });
    const parsedPayload = accessTokenPayloadSchema.parse(payload);
    return { userId: parsedPayload.sub, sessionId: parsedPayload.sid };
  } catch (error) {
    if (error instanceof joseErrors.JOSEError || error instanceof z.ZodError) {
      throw new AppError('unauthenticated', 'Your session has expired. Please sign in again.');
    }
    throw error;
  }
}
