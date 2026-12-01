import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AuditAction } from '../../generated/prisma/enums.js';
import { friendlyErrorMap, parseRequestInput } from '../../http/validation.js';
import type { Database } from '../../lib/database.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';
import { memberInputSchema, toMemberData, type MemberInput } from './member.js';

// A church this size imports a few hundred people at most; this bounds one request.
const MAXIMUM_IMPORT_ROWS = 2000;

const importBodySchema = z.object({
  // Each row is checked on its own below, so one bad row never blocks the rest.
  rows: z.array(z.unknown()).min(1, { message: 'The file has no rows.' }).max(MAXIMUM_IMPORT_ROWS),
  // false: only check and preview. true: save the rows that are ready.
  confirm: z.boolean(),
});

type RowStatus = 'ready' | 'duplicate' | 'invalid';

type CheckedRow = {
  // 1-based, counting data rows after the header, as the Secretary sees them.
  row: number;
  fullName: string;
  status: RowStatus;
  messages: string[];
  input: MemberInput | null;
};

// The spreadsheet's column names, so a message points at the cell to fix.
const COLUMN_NAMES: Record<string, string> = {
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
  category: 'Category',
  departmentIds: 'Departments',
};

/** "Departments: "Drama" is not a department..." instead of a schema path. */
function describeIssue(row: unknown, issue: z.core.$ZodIssue): string {
  const [field, index] = issue.path;
  const column = typeof field === 'string' ? (COLUMN_NAMES[field] ?? field) : '';
  if (field === 'departmentIds' && typeof index === 'number') {
    const parsed = z.object({ departmentIds: z.array(z.unknown()) }).safeParse(row);
    const name = parsed.success ? String(parsed.data.departmentIds[index]) : '';
    return `Departments: "${name}" is not a department. Use the names on the Departments screen.`;
  }
  if (field === 'gender') {
    return 'Gender: write Male or Female.';
  }
  if (field === 'category') {
    return 'Category: write Full Member, New Convert or Inactive Member.';
  }
  if (field === 'maritalStatus') {
    return 'Marital status: write Single, Married, Widowed or Divorced, or leave it empty.';
  }
  return column === '' ? issue.message : `${column}: ${issue.message}`;
}

function readFullName(row: unknown): string {
  const parsed = z.object({ fullName: z.string() }).safeParse(row);
  return parsed.success ? parsed.data.fullName.trim() : '';
}

/** Validates every row and marks duplicates of existing members or of earlier rows. */
async function checkRows(database: Database, rows: unknown[]): Promise<CheckedRow[]> {
  const parsedRows = rows.map((row, index) => {
    const parsed = memberInputSchema.safeParse(row, { error: friendlyErrorMap });
    return {
      row: index + 1,
      fullName: readFullName(row),
      original: row,
      parsed,
    };
  });

  const phones = parsedRows.flatMap(({ parsed }) =>
    parsed.success && parsed.data.phone !== null ? [parsed.data.phone] : [],
  );
  const emails = parsedRows.flatMap(({ parsed }) =>
    parsed.success && parsed.data.email !== null ? [parsed.data.email] : [],
  );
  const departmentIds = parsedRows.flatMap(({ parsed }) =>
    parsed.success ? parsed.data.departmentIds : [],
  );
  const [existingMembers, existingDepartments] = await Promise.all([
    database.member.findMany({
      where: { OR: [{ phone: { in: phones } }, { email: { in: emails } }] },
      select: { phone: true, email: true },
    }),
    database.department.findMany({
      where: { id: { in: [...new Set(departmentIds)] } },
      select: { id: true },
    }),
  ]);
  const knownPhones = new Set(existingMembers.flatMap((member) => member.phone ?? []));
  const knownEmails = new Set(existingMembers.flatMap((member) => member.email ?? []));
  const knownDepartmentIds = new Set(existingDepartments.map((department) => department.id));
  const phonesInFile = new Map<string, number>();
  const emailsInFile = new Map<string, number>();

  return parsedRows.map(({ row, fullName, original, parsed }) => {
    if (!parsed.success) {
      return {
        row,
        fullName,
        status: 'invalid',
        messages: [...new Set(parsed.error.issues.map((issue) => describeIssue(original, issue)))],
        input: null,
      };
    }
    const input = parsed.data;
    if (input.departmentIds.some((id) => !knownDepartmentIds.has(id))) {
      return {
        row,
        fullName: input.fullName,
        status: 'invalid',
        messages: ['departments: Use department names from the Departments screen.'],
        input: null,
      };
    }
    const messages: string[] = [];
    if (input.phone !== null) {
      if (knownPhones.has(input.phone)) {
        messages.push(`A member with phone ${input.phone} is already registered.`);
      } else if (phonesInFile.has(input.phone)) {
        messages.push(`Same phone as row ${String(phonesInFile.get(input.phone))}.`);
      } else {
        phonesInFile.set(input.phone, row);
      }
    }
    if (input.email !== null) {
      if (knownEmails.has(input.email)) {
        messages.push(`A member with email ${input.email} is already registered.`);
      } else if (emailsInFile.has(input.email)) {
        messages.push(`Same email as row ${String(emailsInFile.get(input.email))}.`);
      } else {
        emailsInFile.set(input.email, row);
      }
    }
    return {
      row,
      fullName: input.fullName,
      status: messages.length === 0 ? 'ready' : 'duplicate',
      messages,
      input: messages.length === 0 ? input : null,
    };
  });
}

type MemberImportRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
};

/**
 * Bulk import from the Secretary's spreadsheet (PRD 5.3.2). The frontend reads
 * the CSV and sends the rows twice: first to preview (`confirm: false`), then
 * to save (`confirm: true`). Duplicates (same phone or email as an existing
 * member or an earlier row) and invalid rows are skipped, never overwritten.
 */
export function createMemberImportRouter(dependencies: MemberImportRouterDependencies): Router {
  const { database, authenticate } = dependencies;
  const router = Router();

  router.post(
    '/members/import',
    authenticate,
    requirePermission('members.import'),
    async (request, response) => {
      const actorId = getAuthentication(request).userId;
      const body = parseRequestInput(importBodySchema, request.body);
      const checked = await checkRows(database, body.rows);
      const ready = checked.flatMap((row) => (row.input === null ? [] : [row.input]));

      let createdCount = 0;
      if (body.confirm && ready.length > 0) {
        createdCount = await database.$transaction(async (transaction) => {
          for (const input of ready) {
            const created = await transaction.member.create({
              data: {
                ...toMemberData(input),
                departments: {
                  create: [...new Set(input.departmentIds)].map((departmentId) => ({
                    departmentId,
                  })),
                },
              },
            });
            await recordAuditEntry(transaction, {
              actorId,
              action: AuditAction.MEMBER_REGISTERED,
              entityType: 'member',
              entityId: created.id,
              details: { category: created.category, imported: true },
            });
          }
          await recordAuditEntry(transaction, {
            actorId,
            action: AuditAction.MEMBERS_IMPORTED,
            entityType: 'member_import',
            entityId: actorId,
            details: {
              created: ready.length,
              skipped: checked.length - ready.length,
            },
          });
          return ready.length;
        });
      }

      response.json({
        rows: checked.map(({ row, fullName, status, messages }) => ({
          row,
          fullName,
          status,
          messages,
        })),
        readyCount: ready.length,
        duplicateCount: checked.filter((row) => row.status === 'duplicate').length,
        invalidCount: checked.filter((row) => row.status === 'invalid').length,
        createdCount,
      });
    },
  );

  return router;
}
