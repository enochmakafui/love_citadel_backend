import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FinanceEntryKind, StaffRole } from '../src/generated/prisma/enums.js';
import {
  createSignedInStaff,
  createTestDatabase,
  readErrorResponse,
  resetDatabase,
  startTestApp,
} from './helpers.js';

const database = createTestDatabase();
const NOW = new Date('2026-11-30T12:00:00Z');

const entrySchema = z.object({
  id: z.uuid(),
  amountPesewas: z.number(),
  reversesEntryId: z.uuid().nullable(),
});
const summarySchema = z.object({
  incomePesewas: z.number(),
  expensePesewas: z.number(),
  netMovementPesewas: z.number(),
});

async function createCategories() {
  const [tithes, utilities] = await Promise.all([
    database.financeCategory.create({ data: { kind: FinanceEntryKind.INCOME, name: 'Tithes' } }),
    database.financeCategory.create({
      data: { kind: FinanceEntryKind.EXPENSE, name: 'Utilities' },
    }),
  ]);
  return { tithes, utilities };
}

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('finance entries', () => {
  it('keeps a receipt as the Drive link of the file and refuses other addresses', async () => {
    const { tithes } = await createCategories();
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database, { currentTime: () => NOW });
    const entry = {
      kind: 'INCOME',
      categoryId: tithes.id,
      amountPesewas: 5_000,
      entryDate: '2026-11-29',
      description: 'Offering',
    };

    const withReceipt = await request(app)
      .post('/api/finance/entries')
      .set('Authorization', authorization)
      .send({
        ...entry,
        receiptUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing',
      });
    const foreign = await request(app)
      .post('/api/finance/entries')
      .set('Authorization', authorization)
      .send({ ...entry, receiptUrl: 'https://evil.example.com/receipt.pdf' });

    expect(withReceipt.status).toBe(201);
    expect(z.object({ receiptUrl: z.string() }).parse(withReceipt.body).receiptUrl).toBe(
      'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view',
    );
    expect(foreign.status).toBe(400);
  });

  it('records income and expenses and reports Net Financial Movement', async () => {
    const { tithes, utilities } = await createCategories();
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database, { currentTime: () => NOW });

    await request(app).post('/api/finance/entries').set('Authorization', authorization).send({
      kind: 'INCOME',
      categoryId: tithes.id,
      amountPesewas: 125_050,
      entryDate: '2026-11-29',
      description: 'Sunday tithes',
      receiptUrl: null,
    });
    await request(app).post('/api/finance/entries').set('Authorization', authorization).send({
      kind: 'EXPENSE',
      categoryId: utilities.id,
      amountPesewas: 40_000,
      entryDate: '2026-11-30',
      description: 'Electricity',
      receiptUrl: null,
    });

    const summary = await request(app)
      .get('/api/finance/summary?from=2026-11-01&to=2026-11-30')
      .set('Authorization', authorization);
    expect(summarySchema.parse(summary.body)).toEqual({
      incomePesewas: 125_050,
      expensePesewas: 40_000,
      netMovementPesewas: 85_050,
    });
  });

  it('refuses a category of the other kind and a date in the future', async () => {
    const { tithes } = await createCategories();
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database, { currentTime: () => NOW });
    const entry = {
      kind: 'EXPENSE',
      categoryId: tithes.id,
      amountPesewas: 1000,
      entryDate: '2026-11-30',
      description: '',
      receiptUrl: null,
    };

    const wrongKind = await request(app)
      .post('/api/finance/entries')
      .set('Authorization', authorization)
      .send(entry);
    const future = await request(app)
      .post('/api/finance/entries')
      .set('Authorization', authorization)
      .send({ ...entry, kind: 'INCOME', entryDate: '2026-12-01' });

    expect(wrongKind.status).toBe(400);
    expect(future.status).toBe(400);
  });

  it('corrects a mistake with a reversal that keeps the original, once only', async () => {
    const { tithes } = await createCategories();
    const { authorization } = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const app = await startTestApp(database, { currentTime: () => NOW });
    const created = await request(app)
      .post('/api/finance/entries')
      .set('Authorization', authorization)
      .send({
        kind: 'INCOME',
        categoryId: tithes.id,
        amountPesewas: 50_000,
        entryDate: '2026-11-29',
        description: 'Typed the wrong amount',
        receiptUrl: null,
      });
    const original = entrySchema.parse(created.body);

    const reversal = await request(app)
      .post(`/api/finance/entries/${original.id}/reverse`)
      .set('Authorization', authorization)
      .send({ reason: 'Wrong amount' });
    const again = await request(app)
      .post(`/api/finance/entries/${original.id}/reverse`)
      .set('Authorization', authorization)
      .send({ reason: 'Wrong amount' });
    const reversalOfReversal = await request(app)
      .post(`/api/finance/entries/${entrySchema.parse(reversal.body).id}/reverse`)
      .set('Authorization', authorization)
      .send({ reason: 'Undo' });

    expect(reversal.status).toBe(201);
    expect(entrySchema.parse(reversal.body).reversesEntryId).toBe(original.id);
    expect(again.status).toBe(409);
    expect(reversalOfReversal.status).toBe(400);
    const stillThere = await database.financeEntry.count({ where: { id: original.id } });
    expect(stillThere).toBe(1);
    const summary = await request(app)
      .get('/api/finance/summary')
      .set('Authorization', authorization);
    expect(summarySchema.parse(summary.body).incomePesewas).toBe(0);
  });

  it('lets the Pastor view but not record, and keeps the Secretary out', async () => {
    const { tithes } = await createCategories();
    const pastor = await createSignedInStaff(database, { role: StaffRole.PASTOR });
    const secretary = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database, { currentTime: () => NOW });

    const pastorViews = await request(app)
      .get('/api/finance/entries')
      .set('Authorization', pastor.authorization);
    const pastorRecords = await request(app)
      .post('/api/finance/entries')
      .set('Authorization', pastor.authorization)
      .send({
        kind: 'INCOME',
        categoryId: tithes.id,
        amountPesewas: 100,
        entryDate: '2026-11-30',
        description: '',
        receiptUrl: null,
      });
    const secretaryViews = await request(app)
      .get('/api/finance/summary')
      .set('Authorization', secretary.authorization);

    expect(pastorViews.status).toBe(200);
    expect(pastorRecords.status).toBe(403);
    expect(secretaryViews.status).toBe(403);
    expect(readErrorResponse(secretaryViews.body).code).toBe('forbidden');
  });
});
