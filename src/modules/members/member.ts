import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { Gender, MaritalStatus, MembershipCategory } from '../../generated/prisma/enums.js';
import {
  calendarDateSchema,
  formatCalendarDate,
  formatOptionalCalendarDate,
  toCalendarDate,
} from '../../lib/calendar-date.js';
import { optionalPhoneSchema } from '../../lib/ghana-phone.js';

// Blank text from a form means "not given".
function optionalText(maximumLength: number) {
  return z
    .string()
    .trim()
    .max(maximumLength)
    .nullable()
    .transform((text) => (text === null || text === '' ? null : text));
}

/** What the member form sends (the frontend's MemberInput). */
export const memberInputSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  gender: z.enum(Gender),
  dateOfBirth: calendarDateSchema.nullable(),
  phone: optionalPhoneSchema,
  email: z
    .string()
    .trim()
    .toLowerCase()
    .nullable()
    .transform((email) => (email === '' ? null : email))
    .pipe(z.email({ message: 'Enter a valid email address.' }).nullable()),
  address: optionalText(300),
  occupation: optionalText(120),
  maritalStatus: z.enum(MaritalStatus).nullable(),
  dateJoined: calendarDateSchema,
  emergencyContactName: optionalText(120),
  emergencyContactPhone: optionalPhoneSchema,
  category: z.enum(MembershipCategory),
  departmentIds: z.array(z.uuid()).max(20),
});

export type MemberInput = z.infer<typeof memberInputSchema>;

/** The member columns from the form (departments are saved separately). */
export function toMemberData(input: MemberInput) {
  return {
    fullName: input.fullName,
    gender: input.gender,
    dateOfBirth: input.dateOfBirth === null ? null : toCalendarDate(input.dateOfBirth),
    phone: input.phone,
    email: input.email,
    address: input.address,
    occupation: input.occupation,
    maritalStatus: input.maritalStatus,
    dateJoined: toCalendarDate(input.dateJoined),
    emergencyContactName: input.emergencyContactName,
    emergencyContactPhone: input.emergencyContactPhone,
    category: input.category,
  };
}

export const MEMBER_INCLUDE = {
  departments: { include: { department: { select: { id: true, name: true } } } },
} as const satisfies Prisma.MemberInclude;

export type MemberWithDepartments = Prisma.MemberGetPayload<{ include: typeof MEMBER_INCLUDE }>;

/** The frontend's Member (src/types/members.ts). */
export function toMemberResponse(member: MemberWithDepartments) {
  return {
    id: member.id,
    fullName: member.fullName,
    gender: member.gender,
    dateOfBirth: formatOptionalCalendarDate(member.dateOfBirth),
    phone: member.phone,
    email: member.email,
    address: member.address,
    occupation: member.occupation,
    maritalStatus: member.maritalStatus,
    dateJoined: formatCalendarDate(member.dateJoined),
    emergencyContactName: member.emergencyContactName,
    emergencyContactPhone: member.emergencyContactPhone,
    category: member.category,
    departments: member.departments
      .map((membership) => membership.department)
      .sort((first, second) => first.name.localeCompare(second.name)),
    photoUrl: member.photoUrl,
  };
}

// The labels people see in the member's history, in the order of the form.
const HISTORY_FIELD_LABELS = {
  fullName: 'Full name',
  gender: 'Gender',
  dateOfBirth: 'Date of birth',
  phone: 'Phone',
  email: 'Email',
  address: 'Address',
  occupation: 'Occupation',
  maritalStatus: 'Marital status',
  dateJoined: 'Date joined',
  emergencyContactName: 'Emergency contact name',
  emergencyContactPhone: 'Emergency contact phone',
  category: 'Membership category',
  departments: 'Departments',
} as const;

type MemberSnapshot = Record<keyof typeof HISTORY_FIELD_LABELS, string | null>;

/** Every tracked field as text, so a before and after can be compared and stored. */
export function toMemberSnapshot(member: ReturnType<typeof toMemberResponse>): MemberSnapshot {
  return {
    fullName: member.fullName,
    gender: member.gender,
    dateOfBirth: member.dateOfBirth,
    phone: member.phone,
    email: member.email,
    address: member.address,
    occupation: member.occupation,
    maritalStatus: member.maritalStatus,
    dateJoined: member.dateJoined,
    emergencyContactName: member.emergencyContactName,
    emergencyContactPhone: member.emergencyContactPhone,
    category: member.category,
    departments:
      member.departments.length === 0
        ? null
        : member.departments.map((department) => department.name).join(', '),
  };
}

export type MemberChange = { field: string; oldValue: string | null; newValue: string | null };

/** One history row per field that changed (PRD 5.3.4). */
export function listMemberChanges(before: MemberSnapshot, after: MemberSnapshot): MemberChange[] {
  const fields = Object.keys(HISTORY_FIELD_LABELS).filter(
    (field): field is keyof typeof HISTORY_FIELD_LABELS => field in before,
  );
  return fields
    .filter((field) => before[field] !== after[field])
    .map((field) => ({
      field: HISTORY_FIELD_LABELS[field],
      oldValue: before[field],
      newValue: after[field],
    }));
}
