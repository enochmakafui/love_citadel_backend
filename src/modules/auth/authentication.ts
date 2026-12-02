import type { Request, RequestHandler } from 'express';
import type { StaffRole } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import type { Database } from '../../lib/database.js';
import { verifyAccessToken } from './access-token.js';
import { permissionsFor, type Permission } from './permissions.js';

export type AuthenticationContext = {
  userId: string;
  sessionId: string;
  role: StaffRole;
  // The member record linked to this account, if any (Department Leaders).
  memberId: string | null;
  permissions: ReadonlySet<Permission>;
};

// Keyed by request object instead of adding a property to Express's Request,
// so the context is only reachable through getAuthentication.
const authenticationByRequest = new WeakMap<Request, AuthenticationContext>();

/**
 * Returns the context set by `authenticate`. Throws if the route forgot to
 * mount `authenticate`, which is a programming error, not a client error.
 */
export function getAuthentication(request: Request): AuthenticationContext {
  const authentication = authenticationByRequest.get(request);
  if (authentication === undefined) {
    throw new Error(
      `getAuthentication called on ${request.method} ${request.path} without the authenticate middleware`,
    );
  }
  return authentication;
}

const BEARER_PREFIX = 'Bearer ';

function readBearerToken(request: Request): string {
  const authorizationHeader = request.headers.authorization;
  if (authorizationHeader?.startsWith(BEARER_PREFIX) !== true) {
    throw new AppError('unauthenticated', 'Please sign in to continue.');
  }
  const token = authorizationHeader.slice(BEARER_PREFIX.length).trim();
  if (token.length === 0) {
    throw new AppError('unauthenticated', 'Please sign in to continue.');
  }
  return token;
}

export type AuthenticationDependencies = {
  database: Database;
  accessTokenSecret: string;
  currentTime: () => Date;
};

/**
 * Builds the one shared middleware that protects every signed-in route.
 * The role and permissions are read from the database on every request rather
 * than trusted from the token, so changing someone's role or deactivating
 * them takes effect on their next request. A signed-out (revoked) session is
 * refused even while its token has not expired.
 */
export function createAuthenticate(dependencies: AuthenticationDependencies): RequestHandler {
  return buildAuthenticate(dependencies, { refuseWhilePasswordChangeIsDue: true });
}

/**
 * For the few routes a person must still reach while they owe a new password
 * (change it, see who they are, sign out). Everything else uses createAuthenticate.
 */
export function createAuthenticateAllowingPasswordChange(
  dependencies: AuthenticationDependencies,
): RequestHandler {
  return buildAuthenticate(dependencies, { refuseWhilePasswordChangeIsDue: false });
}

function buildAuthenticate(
  dependencies: AuthenticationDependencies,
  options: { refuseWhilePasswordChangeIsDue: boolean },
): RequestHandler {
  return async (request, _response, next) => {
    const token = readBearerToken(request);
    const now = dependencies.currentTime();
    const claims = await verifyAccessToken(token, dependencies.accessTokenSecret, now);

    const session = await dependencies.database.session.findUnique({
      where: { id: claims.sessionId },
      include: { user: true },
    });
    const sessionIsUsable =
      session !== null &&
      session.userId === claims.userId &&
      session.revokedAt === null &&
      session.expiresAt > now &&
      session.user.isActive;
    if (!sessionIsUsable) {
      throw new AppError('unauthenticated', 'Your session has expired. Please sign in again.');
    }

    if (options.refuseWhilePasswordChangeIsDue && session.user.mustChangePassword) {
      throw new AppError('forbidden', 'Choose a new password before you continue.');
    }

    authenticationByRequest.set(request, {
      userId: session.userId,
      sessionId: session.id,
      role: session.user.role,
      memberId: session.user.memberId,
      permissions: permissionsFor(session.user.role, session.user.extraPermissions),
    });
    next();
  };
}

/** Mount after `authenticate`. Refuses (403) anyone whose role lacks the permission. */
export function requirePermission(permission: Permission): RequestHandler {
  return (request, _response, next) => {
    if (!getAuthentication(request).permissions.has(permission)) {
      throw new AppError('forbidden', 'You do not have permission to do this.');
    }
    next();
  };
}
