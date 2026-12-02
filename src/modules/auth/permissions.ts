import { StaffRole } from '../../generated/prisma/enums.js';

// The permission matrix from the PRD (section 6). The frontend keeps a copy in
// src/utils/permissions.ts only to decide what to show; THIS one is the
// security. Keep the two the same. Deny by default: a permission not listed
// for a role is refused.
export const PERMISSIONS = [
  'dashboard.view',
  'members.view',
  'members.manage',
  'members.import',
  'attendance.view',
  'attendance.manage',
  'departments.view',
  'departments.manage',
  'finance.view',
  'finance.record',
  'announcements.manage',
  'events.manage',
  'gallery.manage',
  // Reads testimonies sent from the website and decides which become public.
  'testimonies.manage',
  // Prayer requests are private: only the Pastor reads them (decided
  // 2026-11-30, docs/DECISIONS.md in the frontend).
  'prayerRequests.view',
  'siteContent.manage',
  'reports.view',
  'users.manage',
  'audit.view',
  'config.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  [StaffRole.PASTOR]: [
    'dashboard.view',
    'members.view',
    'attendance.view',
    'departments.view',
    'finance.view',
    'announcements.manage',
    'events.manage',
    'siteContent.manage',
    'reports.view',
    'users.manage',
    'audit.view',
    'prayerRequests.view',
  ],
  [StaffRole.SECRETARY]: [
    'dashboard.view',
    'members.view',
    'members.manage',
    'members.import',
    'attendance.view',
    'attendance.manage',
    'departments.view',
    'departments.manage',
    'testimonies.manage',
    'announcements.manage',
    'events.manage',
    'siteContent.manage',
    'reports.view',
  ],
  [StaffRole.TREASURER]: ['dashboard.view', 'finance.view', 'finance.record', 'reports.view'],
  [StaffRole.MEDIA_HEAD]: ['dashboard.view', 'gallery.manage'],
  // Limited further to the departments this person leads (see departments routes).
  [StaffRole.DEPARTMENT_LEADER]: ['dashboard.view', 'departments.view'],
  [StaffRole.SYSTEM_ADMIN]: ['dashboard.view', 'users.manage', 'audit.view', 'config.manage'],
};

export function isPermission(value: string): value is Permission {
  return PERMISSIONS.some((permission) => permission === value);
}

/** The role's permissions plus any granted one by one. Unknown extra strings are ignored. */
export function permissionsFor(
  role: StaffRole,
  extraPermissions: readonly string[],
): Set<Permission> {
  return new Set([...ROLE_PERMISSIONS[role], ...extraPermissions.filter(isPermission)]);
}
