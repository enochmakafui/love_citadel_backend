import type { Prisma } from '../../generated/prisma/client.js';
import type { AuditAction } from '../../generated/prisma/enums.js';

export const AUDIT_ENTITY_TYPES = [
  'user',
  'member',
  'member_import',
  'gallery_import',
  'department',
  'attendance_record',
  'event',
  'announcement',
  'finance_entry',
  'sermon',
  'gallery_photo',
  'prayer_request',
  'testimony',
  'check_in_session',
] as const;

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

type AuditRecord = {
  // Null for actions with no signed-in person, such as setting a password from a link.
  actorId: string | null;
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: string;
  // Facts about the change, never passwords, tokens or prayer request text.
  details: Prisma.InputJsonObject;
};

/**
 * Writes one audit entry. Takes the transaction client, not the database, so
 * every caller writes the entry in the same transaction as the change it
 * records: the change and its record commit together or not at all.
 */
export async function recordAuditEntry(
  transaction: Prisma.TransactionClient,
  record: AuditRecord,
): Promise<void> {
  await transaction.auditLogEntry.create({ data: record });
}
