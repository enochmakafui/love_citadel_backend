import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { StaffRole } from '../src/generated/prisma/enums.js';
import { createStaffUser, createTestDatabase, resetDatabase, startTestApp } from './helpers.js';

const database = createTestDatabase();
const NOW = new Date('2026-11-29T12:00:00Z');

function dateOnly(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00Z`);
}

beforeEach(async () => {
  await resetDatabase(database);
});

afterAll(async () => {
  await database.$disconnect();
});

describe('GET /api/public/events', () => {
  it('returns only published events, split into upcoming and past by date in Ghana', async () => {
    const secretary = await createStaffUser(database, { role: StaffRole.SECRETARY });
    const event = { venue: 'Main hall', createdById: secretary.id };
    await database.event.createMany({
      data: [
        { ...event, title: 'Carol service', startDate: dateOnly('2026-12-20'), isPublished: true },
        { ...event, title: 'Draft retreat', startDate: dateOnly('2026-12-27'), isPublished: false },
        { ...event, title: 'Harvest', startDate: dateOnly('2026-10-04'), isPublished: true },
        {
          ...event,
          title: 'Crusade',
          startDate: dateOnly('2026-11-27'),
          endDate: dateOnly('2026-11-29'),
          isPublished: true,
        },
      ],
    });
    const app = await startTestApp(database, { currentTime: () => NOW });

    const upcoming = await request(app).get('/api/public/events?when=upcoming');
    const past = await request(app).get('/api/public/events?when=past');

    expect(upcoming.body).toEqual([
      expect.objectContaining({ title: 'Crusade', endDate: '2026-11-29' }),
      expect.objectContaining({ title: 'Carol service', startDate: '2026-12-20' }),
    ]);
    expect(past.body).toEqual([expect.objectContaining({ title: 'Harvest' })]);
  });
});

describe('POST /api/public/prayer-requests', () => {
  it('keeps no name or contact on an anonymous request, even when they were sent', async () => {
    const app = await startTestApp(database);

    const response = await request(app).post('/api/public/prayer-requests').send({
      name: 'Kojo',
      contact: '024 000 0000',
      request: 'Please pray for my exams.',
      anonymous: true,
    });

    expect(response.status).toBe(201);
    const saved = await database.prayerRequest.findFirstOrThrow();
    expect(saved).toMatchObject({ name: null, contact: null, isAnonymous: true });
  });

  it('is rate-limited per visitor', async () => {
    const app = await startTestApp(database, {
      publicFormRateLimit: { limit: 1, windowMilliseconds: 60_000 },
    });
    const prayerRequest = { name: null, contact: null, request: 'Healing.', anonymous: true };
    await request(app).post('/api/public/prayer-requests').send(prayerRequest);

    const response = await request(app).post('/api/public/prayer-requests').send(prayerRequest);

    expect(response.status).toBe(429);
  });
});

describe('POST /api/public/contact', () => {
  it('saves a message with the phone number in +233 form', async () => {
    const app = await startTestApp(database);

    const response = await request(app).post('/api/public/contact').send({
      name: 'Efua',
      email: '',
      phone: '0201234567',
      subject: 'Visiting',
      message: 'What time is the Sunday service?',
    });

    expect(response.status).toBe(201);
    const saved = await database.contactMessage.findFirstOrThrow();
    expect(saved).toMatchObject({ email: null, phone: '+233201234567' });
  });
});
