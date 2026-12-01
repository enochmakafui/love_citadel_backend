import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { StaffRole } from '../src/generated/prisma/enums.js';
import { createSignedInStaff, createTestDatabase, resetDatabase, startTestApp } from './helpers.js';

const database = createTestDatabase();
const summarySchema = z.record(z.string(), z.unknown());

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('GET /api/reports/dashboard', () => {
  it('sends each role only the sections it may see', async () => {
    const treasurer = await createSignedInStaff(database, { role: StaffRole.TREASURER });
    const secretary = await createSignedInStaff(database, { role: StaffRole.SECRETARY });
    const app = await startTestApp(database);

    const treasurerView = await request(app)
      .get('/api/reports/dashboard')
      .set('Authorization', treasurer.authorization);
    const secretaryView = await request(app)
      .get('/api/reports/dashboard')
      .set('Authorization', secretary.authorization);

    expect(Object.keys(summarySchema.parse(treasurerView.body))).toEqual(['finance']);
    expect(Object.keys(summarySchema.parse(secretaryView.body)).sort()).toEqual([
      'attendance',
      'departments',
      'events',
      'members',
    ]);
  });
});
