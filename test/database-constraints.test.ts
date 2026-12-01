import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditAction, FinanceEntryKind, StaffRole } from '../src/generated/prisma/enums.js';
import { createStaffUser, createTestDatabase, resetDatabase } from './helpers.js';

// The hand-written SQL in prisma/migrations/20261129120000_init.
const database = createTestDatabase();

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('database rules', () => {
  it('refuses attendance with more first-time visitors than the total', async () => {
    const secretary = await createStaffUser(database, { role: StaffRole.SECRETARY });

    await expect(
      database.attendanceRecord.create({
        data: {
          serviceName: 'Sunday Worship Service',
          serviceDate: new Date('2026-11-29T00:00:00Z'),
          total: 5,
          firstTimeVisitors: 6,
          recordedById: secretary.id,
        },
      }),
    ).rejects.toThrow();
  });

  it('keeps the audit log append-only', async () => {
    const admin = await createStaffUser(database, { role: StaffRole.SYSTEM_ADMIN });
    const entry = await database.auditLogEntry.create({
      data: {
        actorId: admin.id,
        action: AuditAction.SIGNED_IN,
        entityType: 'user',
        entityId: admin.id,
      },
    });

    await expect(
      database.auditLogEntry.update({
        where: { id: entry.id },
        data: { details: { edited: true } },
      }),
    ).rejects.toThrow();
    await expect(database.auditLogEntry.delete({ where: { id: entry.id } })).rejects.toThrow();
  });

  it('keeps finance entries append-only and their amounts positive', async () => {
    const treasurer = await createStaffUser(database, { role: StaffRole.TREASURER });
    const tithes = await database.financeCategory.create({
      data: { name: 'Tithes', kind: FinanceEntryKind.INCOME },
    });
    const entry = {
      kind: FinanceEntryKind.INCOME,
      categoryId: tithes.id,
      entryDate: new Date('2026-11-29T00:00:00Z'),
      recordedById: treasurer.id,
    };
    const saved = await database.financeEntry.create({ data: { ...entry, amountPesewas: 5850 } });

    await expect(
      database.financeEntry.create({ data: { ...entry, amountPesewas: 0 } }),
    ).rejects.toThrow();
    await expect(database.financeEntry.delete({ where: { id: saved.id } })).rejects.toThrow();
  });
});
