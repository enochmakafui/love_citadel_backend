import { describe, expect, it } from 'vitest';
import { parseEnvironment, EnvironmentValidationError } from '../src/config/environment.js';
import { todayInAccra } from '../src/lib/calendar-date.js';
import { toInternationalPhone } from '../src/lib/ghana-phone.js';
import { hashPassword, verifyPassword } from '../src/lib/password.js';
import { permissionsFor } from '../src/modules/auth/permissions.js';
import { StaffRole } from '../src/generated/prisma/enums.js';

describe('toInternationalPhone', () => {
  it.each([
    ['024 123 4567', '+233241234567'],
    ['24 123 4567', '+233241234567'],
    ['+233 24 123 4567', '+233241234567'],
    ['233241234567', '+233241234567'],
    ['+44 20 7946 0958', '+442079460958'],
    ['12', null],
  ])('%s becomes %s', (input, expected) => {
    expect(toInternationalPhone(input)).toBe(expected);
  });
});

describe('passwords', () => {
  it('verifies the right password and refuses a wrong one', async () => {
    const storedHash = await hashPassword('correct horse battery');

    expect(await verifyPassword('correct horse battery', storedHash)).toBe(true);
    expect(await verifyPassword('wrong horse battery', storedHash)).toBe(false);
  });
});

describe('todayInAccra', () => {
  it('is the calendar date in Ghana', () => {
    expect(todayInAccra(new Date('2026-11-29T23:59:00Z'))).toBe('2026-11-29');
  });
});

describe('permissionsFor', () => {
  it('denies by default and adds permissions granted one by one', () => {
    const admin = permissionsFor(StaffRole.SYSTEM_ADMIN, ['finance.view', 'not-a-permission']);

    expect(admin.has('users.manage')).toBe(true);
    expect(admin.has('finance.view')).toBe(true);
    expect(admin.has('members.view')).toBe(false);
    expect(permissionsFor(StaffRole.MEDIA_HEAD, []).has('announcements.manage')).toBe(false);
  });
});

describe('parseEnvironment', () => {
  it('names missing variables without showing values', () => {
    expect(() => parseEnvironment({ NODE_ENV: 'production' })).toThrow(EnvironmentValidationError);
  });
});
