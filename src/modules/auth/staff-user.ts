import type { User } from '../../generated/prisma/client.js';
import type { StaffRole } from '../../generated/prisma/enums.js';
import { isPermission, type Permission } from './permissions.js';

/** The signed-in person, as the frontend's AuthUser (src/types/auth.ts). */
export type AuthUser = {
  id: string;
  fullName: string;
  email: string;
  role: StaffRole;
  extraPermissions: Permission[];
  // true until the person replaces the password an admin typed for them
  mustChangePassword: boolean;
};

export function toAuthUser(user: User): AuthUser {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    extraPermissions: user.extraPermissions.filter(isPermission),
    mustChangePassword: user.mustChangePassword,
  };
}

/** A staff account in the Users & roles list, as the frontend's StaffUser (src/types/users.ts). */
export type StaffUserSummary = {
  id: string;
  fullName: string;
  email: string;
  role: StaffRole;
  active: boolean;
  lastSignInAt: string | null;
  // Set when the person asked for a reset from the sign-in page and no admin has acted yet.
  passwordResetRequestedAt: string | null;
};

export function toStaffUserSummary(user: User): StaffUserSummary {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    active: user.isActive,
    lastSignInAt: user.lastSignInAt?.toISOString() ?? null,
    passwordResetRequestedAt: user.passwordResetRequestedAt?.toISOString() ?? null,
  };
}
