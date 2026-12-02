import { Router } from 'express';
import { z } from 'zod';
import { parseRequestInput } from '../../http/validation.js';
import {
  formatCalendarDate,
  formatOptionalCalendarDate,
  todayInAccra,
  toCalendarDate,
} from '../../lib/calendar-date.js';
import type { Database } from '../../lib/database.js';
import { optionalPhoneSchema } from '../../lib/ghana-phone.js';
import { createRateLimiter, type RateLimit } from '../../lib/rate-limit.js';

// The public website asks for a few items at a time; never the whole table.
const MAXIMUM_LIST_LIMIT = 50;
const DEFAULT_LIST_LIMIT = 20;

const limitQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAXIMUM_LIST_LIMIT).default(DEFAULT_LIST_LIMIT),
});

const eventsQuerySchema = limitQuerySchema.extend({
  when: z.enum(['upcoming', 'past']),
});

function optionalText(maximumLength: number) {
  return z
    .string()
    .trim()
    .max(maximumLength)
    .nullable()
    .transform((text) => (text === null || text === '' ? null : text));
}

const prayerRequestBodySchema = z.object({
  name: optionalText(120),
  contact: optionalText(120),
  request: z.string().trim().min(3).max(2000),
  anonymous: z.boolean(),
});

const testimonyBodySchema = z.object({
  name: optionalText(120),
  contact: optionalText(120),
  message: z.string().trim().min(10).max(3000),
  anonymous: z.boolean(),
});

const contactMessageBodySchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .nullable()
    .transform((email) => (email === '' ? null : email))
    .pipe(z.email({ message: 'Enter a valid email address.' }).nullable()),
  phone: optionalPhoneSchema,
  subject: z.string().trim().min(2).max(150),
  message: z.string().trim().min(3).max(2000),
});

export type PublicFormRateLimit = RateLimit;

// Enough for a family sharing one connection; not enough to flood the inbox.
export const DEFAULT_PUBLIC_FORM_RATE_LIMIT: PublicFormRateLimit = {
  limit: 5,
  windowMilliseconds: 60 * 60 * 1000,
};

type PublicRouterDependencies = {
  database: Database;
  currentTime: () => Date;
  formRateLimit: PublicFormRateLimit;
};

/**
 * The public website (no sign-in). Only published content is ever returned,
 * and the browser cannot ask for anything else: no parameter widens what is
 * visible (PRD 9.3). The two forms are rate-limited per IP address (PRD 8.2).
 */
export function createPublicRouter(dependencies: PublicRouterDependencies): Router {
  const { database, currentTime, formRateLimit } = dependencies;
  const router = Router();
  const formLimiter = createRateLimiter(
    formRateLimit,
    'You have sent several messages already. Please try again later.',
  );

  router.get('/public/events', async (request, response) => {
    const query = parseRequestInput(eventsQuerySchema, request.query);
    const today = toCalendarDate(todayInAccra(currentTime()));
    // An event is upcoming until its last day (endDate, or startDate for a
    // one-day event) has passed. Both sides are spelled out: NOT(upcoming)
    // would drop one-day events, because SQL treats `NULL >= today` as unknown.
    const upcoming = {
      OR: [{ endDate: { gte: today } }, { endDate: null, startDate: { gte: today } }],
    };
    const past = {
      OR: [{ endDate: { lt: today } }, { endDate: null, startDate: { lt: today } }],
    };
    const events = await database.event.findMany({
      where: {
        isPublished: true,
        ...(query.when === 'upcoming' ? upcoming : past),
      },
      orderBy:
        query.when === 'upcoming'
          ? [{ startDate: 'asc' }, { startTime: 'asc' }]
          : [{ startDate: 'desc' }, { startTime: 'desc' }],
      take: query.limit,
    });
    response.json(
      events.map((event) => ({
        id: event.id,
        title: event.title,
        description: event.description,
        category: event.category,
        startDate: formatCalendarDate(event.startDate),
        endDate: formatOptionalCalendarDate(event.endDate),
        startTime: event.startTime,
        endTime: event.endTime,
        venue: event.venue,
        imageUrl: event.imageUrl,
      })),
    );
  });

  router.get('/public/announcements', async (request, response) => {
    const query = parseRequestInput(limitQuerySchema, request.query);
    const announcements = await database.announcement.findMany({
      where: { isPublic: true, publishedAt: { not: null, lte: currentTime() } },
      orderBy: { publishedAt: 'desc' },
      take: query.limit,
    });
    response.json(
      announcements.map((announcement) => ({
        id: announcement.id,
        title: announcement.title,
        content: announcement.content,
        imageUrl: announcement.imageUrl,
        publishedAt: announcement.publishedAt?.toISOString() ?? null,
      })),
    );
  });

  router.get('/public/sermons', async (request, response) => {
    const query = parseRequestInput(limitQuerySchema, request.query);
    const sermons = await database.sermon.findMany({
      where: { isPublished: true },
      orderBy: [{ preachedOn: 'desc' }, { createdAt: 'desc' }],
      take: query.limit,
    });
    response.json(
      sermons.map((sermon) => ({
        id: sermon.id,
        title: sermon.title,
        preacher: sermon.preacher,
        preachedOn: formatCalendarDate(sermon.preachedOn),
        platform: sermon.platform,
        url: sermon.url,
        isLivestream: sermon.isLivestream,
      })),
    );
  });

  // Only testimonies the Secretary has published. The contact is never returned,
  // and an anonymous one has no name to return.
  router.get('/public/testimonies', async (request, response) => {
    const query = parseRequestInput(limitQuerySchema, request.query);
    const testimonies = await database.testimony.findMany({
      where: { status: 'PUBLISHED' },
      orderBy: { publishedAt: 'desc' },
      take: query.limit,
    });
    response.json(
      testimonies.map((testimony) => ({
        id: testimony.id,
        name: testimony.name,
        message: testimony.message,
        publishedAt: testimony.publishedAt?.toISOString() ?? null,
      })),
    );
  });

  router.get('/public/gallery', async (request, response) => {
    const query = parseRequestInput(limitQuerySchema, request.query);
    const photos = await database.galleryPhoto.findMany({
      where: { isPublished: true },
      orderBy: { createdAt: 'desc' },
      take: query.limit,
    });
    response.json(
      photos.map((photo) => ({
        id: photo.id,
        imageUrl: photo.imageUrl,
        thumbnailUrl: photo.thumbnailUrl,
        caption: photo.caption,
        album: photo.album,
      })),
    );
  });

  // Private by default. An anonymous request keeps no name or contact, even
  // if the form sent them.
  router.post('/public/prayer-requests', formLimiter, async (request, response) => {
    const body = parseRequestInput(prayerRequestBodySchema, request.body);
    await database.prayerRequest.create({
      data: {
        name: body.anonymous ? null : body.name,
        contact: body.anonymous ? null : body.contact,
        request: body.request,
        isAnonymous: body.anonymous,
      },
    });
    response.status(201).json({ received: true });
  });

  // Waits for the Secretary: nothing sent here is public until it is published.
  // An anonymous testimony keeps no name or contact, even if the form sent them.
  router.post('/public/testimonies', formLimiter, async (request, response) => {
    const body = parseRequestInput(testimonyBodySchema, request.body);
    await database.testimony.create({
      data: {
        name: body.anonymous ? null : body.name,
        contact: body.anonymous ? null : body.contact,
        message: body.message,
        isAnonymous: body.anonymous,
      },
    });
    response.status(201).json({ received: true });
  });

  router.post('/public/contact', formLimiter, async (request, response) => {
    const body = parseRequestInput(contactMessageBodySchema, request.body);
    await database.contactMessage.create({ data: body });
    response.status(201).json({ received: true });
  });

  return router;
}
