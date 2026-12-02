import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditAction, FinanceEntryKind } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { driveReceiptLinkSchema, idParamsSchema } from '../../http/input-schemas.js';
import { buildPage, pageQuerySchema, toSkipTake } from '../../http/pagination.js';
import { buildValidationError, parseRequestInput } from '../../http/validation.js';
import {
  calendarDateSchema,
  formatCalendarDate,
  todayInAccra,
  toCalendarDate,
} from '../../lib/calendar-date.js';
import { isUniqueViolation, type Database } from '../../lib/database.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';

// GH₵ 10 million in pesewas: far above any single church entry, well inside a 32-bit integer.
const MAXIMUM_AMOUNT_PESEWAS = 1_000_000_000;

const entryInputSchema = z.object({
  kind: z.enum(FinanceEntryKind),
  categoryId: z.uuid(),
  amountPesewas: z
    .number()
    .int({ message: 'Enter the amount in cedis and pesewas.' })
    .min(1, { message: 'The amount must be more than zero.' })
    .max(MAXIMUM_AMOUNT_PESEWAS),
  entryDate: calendarDateSchema,
  description: z.string().trim().max(500),
  receiptUrl: driveReceiptLinkSchema,
});

const reversalInputSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});

const periodQuerySchema = z.object({
  from: calendarDateSchema.optional(),
  to: calendarDateSchema.optional(),
});

const listQuerySchema = pageQuerySchema.extend(periodQuerySchema.shape).extend({
  kind: z.enum(FinanceEntryKind).optional(),
  categoryId: z.uuid().optional(),
});

const ENTRY_INCLUDE = {
  category: { select: { name: true } },
  recordedBy: { select: { fullName: true } },
  reversedBy: { select: { id: true } },
} as const satisfies Prisma.FinanceEntryInclude;

type EntryWithDetails = Prisma.FinanceEntryGetPayload<{ include: typeof ENTRY_INCLUDE }>;

/** The frontend's FinanceEntry (src/types/finance.ts). */
function toEntryResponse(entry: EntryWithDetails) {
  return {
    id: entry.id,
    kind: entry.kind,
    categoryId: entry.categoryId,
    categoryName: entry.category.name,
    amountPesewas: entry.amountPesewas,
    entryDate: formatCalendarDate(entry.entryDate),
    description: entry.description,
    receiptUrl: entry.receiptUrl,
    recordedBy: entry.recordedBy.fullName,
    createdAt: entry.createdAt.toISOString(),
    reversesEntryId: entry.reversesEntryId,
    reversedByEntryId: entry.reversedBy?.id ?? null,
  };
}

function periodFilter(query: z.infer<typeof periodQuerySchema>): Prisma.FinanceEntryWhereInput {
  return {
    entryDate: {
      ...(query.from === undefined ? {} : { gte: toCalendarDate(query.from) }),
      ...(query.to === undefined ? {} : { lte: toCalendarDate(query.to) }),
    },
  };
}

/** A reversal cancels its original, so it counts against the same kind. */
function signedAmount(entry: { amountPesewas: number; reversesEntryId: string | null }): number {
  return entry.reversesEntryId === null ? entry.amountPesewas : -entry.amountPesewas;
}

type FinanceRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  currentTime: () => Date;
};

/**
 * Income and expenses (PRD 5.6). Money is whole pesewas. There is no approval
 * step and no delete: the ledger is append-only (a database trigger refuses
 * changes), so a mistake is corrected by a reversal entry that keeps the
 * original. "Net Financial Movement" is income minus expenses, never a bank
 * balance.
 */
export function createFinanceRouter(dependencies: FinanceRouterDependencies): Router {
  const { database, authenticate, currentTime } = dependencies;
  const router = Router();
  const canViewFinance = [authenticate, requirePermission('finance.view')];
  const canRecordFinance = [authenticate, requirePermission('finance.record')];

  router.get('/finance/categories', ...canViewFinance, async (_request, response) => {
    const categories = await database.financeCategory.findMany({
      where: { isActive: true },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    });
    response.json(
      categories.map((category) => ({ id: category.id, name: category.name, kind: category.kind })),
    );
  });

  router.get('/finance/entries', ...canViewFinance, async (request, response) => {
    const query = parseRequestInput(listQuerySchema, request.query);
    const where: Prisma.FinanceEntryWhereInput = {
      ...periodFilter(query),
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
    };
    const [entries, totalElements] = await Promise.all([
      database.financeEntry.findMany({
        where,
        include: ENTRY_INCLUDE,
        orderBy: [{ entryDate: 'desc' }, { createdAt: 'desc' }],
        ...toSkipTake(query),
      }),
      database.financeEntry.count({ where }),
    ]);
    response.json(buildPage(entries.map(toEntryResponse), totalElements, query));
  });

  router.get('/finance/summary', ...canViewFinance, async (request, response) => {
    const query = parseRequestInput(periodQuerySchema, request.query);
    const entries = await database.financeEntry.findMany({
      where: periodFilter(query),
      select: {
        kind: true,
        amountPesewas: true,
        reversesEntryId: true,
        categoryId: true,
        category: { select: { name: true } },
      },
    });
    let incomePesewas = 0;
    let expensePesewas = 0;
    const byCategory = new Map<
      string,
      { categoryId: string; name: string; kind: FinanceEntryKind; totalPesewas: number }
    >();
    for (const entry of entries) {
      const amount = signedAmount(entry);
      if (entry.kind === FinanceEntryKind.INCOME) {
        incomePesewas += amount;
      } else {
        expensePesewas += amount;
      }
      const row = byCategory.get(entry.categoryId) ?? {
        categoryId: entry.categoryId,
        name: entry.category.name,
        kind: entry.kind,
        totalPesewas: 0,
      };
      row.totalPesewas += amount;
      byCategory.set(entry.categoryId, row);
    }
    response.json({
      incomePesewas,
      expensePesewas,
      netMovementPesewas: incomePesewas - expensePesewas,
      byCategory: [...byCategory.values()]
        .filter((row) => row.totalPesewas !== 0)
        .sort((first, second) => second.totalPesewas - first.totalPesewas),
    });
  });

  router.post('/finance/entries', ...canRecordFinance, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const input = parseRequestInput(entryInputSchema, request.body);
    if (input.entryDate > todayInAccra(currentTime())) {
      throw buildValidationError([
        { path: 'entryDate', message: 'Entries cannot be dated in the future.' },
      ]);
    }
    const entry = await database.$transaction(async (transaction) => {
      const category = await transaction.financeCategory.findUnique({
        where: { id: input.categoryId },
      });
      if (category === null || !category.isActive || category.kind !== input.kind) {
        throw buildValidationError([
          { path: 'categoryId', message: 'Choose a category from the list.' },
        ]);
      }
      const created = await transaction.financeEntry.create({
        data: {
          kind: input.kind,
          categoryId: input.categoryId,
          amountPesewas: input.amountPesewas,
          entryDate: toCalendarDate(input.entryDate),
          description: input.description,
          receiptUrl: input.receiptUrl,
          recordedById: actorId,
        },
        include: ENTRY_INCLUDE,
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.FINANCE_ENTRY_RECORDED,
        entityType: 'finance_entry',
        entityId: created.id,
        details: {
          kind: created.kind,
          category: created.category.name,
          amountPesewas: created.amountPesewas,
          entryDate: formatCalendarDate(created.entryDate),
        },
      });
      return created;
    });
    response.status(201).json(toEntryResponse(entry));
  });

  // The correction for a mistake: a new entry that cancels the original, which
  // stays visible. A reversal cannot itself be reversed, and an entry can be
  // reversed once (a unique index backs this up against double submits).
  router.post('/finance/entries/:id/reverse', ...canRecordFinance, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    const { reason } = parseRequestInput(reversalInputSchema, request.body);
    try {
      const reversal = await database.$transaction(async (transaction) => {
        const original = await transaction.financeEntry.findUnique({
          where: { id },
          include: { reversedBy: { select: { id: true } }, category: { select: { name: true } } },
        });
        if (original === null) {
          throw new AppError('not_found', 'This entry no longer exists.');
        }
        if (original.reversesEntryId !== null) {
          throw new AppError('validation_failed', 'A reversal cannot be reversed.');
        }
        if (original.reversedBy !== null) {
          throw new AppError('conflict', 'This entry has already been reversed.');
        }
        const created = await transaction.financeEntry.create({
          data: {
            kind: original.kind,
            categoryId: original.categoryId,
            amountPesewas: original.amountPesewas,
            entryDate: toCalendarDate(todayInAccra(currentTime())),
            description: `Reversal: ${reason}`,
            reversesEntryId: original.id,
            recordedById: actorId,
          },
          include: ENTRY_INCLUDE,
        });
        await recordAuditEntry(transaction, {
          actorId,
          action: AuditAction.FINANCE_ENTRY_REVERSED,
          entityType: 'finance_entry',
          entityId: original.id,
          details: {
            reversalEntryId: created.id,
            amountPesewas: original.amountPesewas,
            category: original.category.name,
            reason,
          },
        });
        return created;
      });
      response.status(201).json(toEntryResponse(reversal));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError('conflict', 'This entry has already been reversed.');
      }
      throw error;
    }
  });

  return router;
}
