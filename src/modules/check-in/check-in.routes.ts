import { Router, type RequestHandler } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { CheckInSession, Prisma } from '../../generated/prisma/client.js';
import { AuditAction } from '../../generated/prisma/enums.js';
import { AppError } from '../../http/errors.js';
import { idParamsSchema } from '../../http/input-schemas.js';
import { buildPage, pageQuerySchema, toSkipTake } from '../../http/pagination.js';
import { parseRequestInput } from '../../http/validation.js';
import { formatCalendarDate, todayInAccra, toCalendarDate } from '../../lib/calendar-date.js';
import { isUniqueViolation, type Database } from '../../lib/database.js';
import { phoneSchema } from '../../lib/ghana-phone.js';
import { createRateLimiter } from '../../lib/rate-limit.js';
import { recordAuditEntry } from '../audit/audit-log.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';
import type { CheckInRateLimit } from './check-in-rate-limit.js';

const DEFAULT_OPEN_MINUTES = 240;
const MAXIMUM_OPEN_MINUTES = 12 * 60;
const MILLISECONDS_PER_MINUTE = 60 * 1000;

const NOT_OPEN_MESSAGE = 'Check-in is not open right now. Please ask an usher.';
const SESSION_NOT_FOUND = 'This check-in no longer exists.';

const openSessionSchema = z.object({
  serviceName: z.string().trim().min(2).max(120),
  durationMinutes: z.number().int().min(15).max(MAXIMUM_OPEN_MINUTES).default(DEFAULT_OPEN_MINUTES),
});

const checkInSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: phoneSchema,
  firstTimeVisitor: z.boolean(),
});

function openAt(now: Date): Prisma.CheckInSessionWhereInput {
  return { closedAt: null, closesAt: { gt: now } };
}

type CheckInRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  currentTime: () => Date;
  // The printed QR code points at <frontendUrl>/check-in.
  frontendUrl: string;
  publicRateLimit: CheckInRateLimit;
};

/**
 * Attendance check-in by QR code. People give their name and phone number; only
 * those who may see attendance (Secretary, Pastor) can read them. The public
 * routes never reveal who has checked in.
 */
export function createCheckInRouter(dependencies: CheckInRouterDependencies): Router {
  const { database, authenticate, currentTime, frontendUrl, publicRateLimit } = dependencies;
  const router = Router();
  const canViewAttendance = [authenticate, requirePermission('attendance.view')];
  const canManageAttendance = [authenticate, requirePermission('attendance.manage')];
  const checkInUrl = new URL('/check-in', frontendUrl).toString();

  async function toSessionResponse(session: CheckInSession) {
    const [total, firstTimeVisitors] = await Promise.all([
      database.checkIn.count({ where: { sessionId: session.id } }),
      database.checkIn.count({ where: { sessionId: session.id, isFirstTimeVisitor: true } }),
    ]);
    return {
      id: session.id,
      serviceName: session.serviceName,
      date: formatCalendarDate(session.serviceDate),
      isOpen: session.closedAt === null && session.closesAt > currentTime(),
      closesAt: session.closesAt.toISOString(),
      total,
      firstTimeVisitors,
    };
  }

  router.get('/public/check-in', async (_request, response) => {
    const session = await database.checkInSession.findFirst({ where: openAt(currentTime()) });
    response.json(
      session === null
        ? { open: false, serviceName: null, date: null }
        : {
            open: true,
            serviceName: session.serviceName,
            date: formatCalendarDate(session.serviceDate),
          },
    );
  });

  // Checking in twice answers exactly like the first time, so nobody can use
  // this to learn whether a phone number has checked in.
  router.post(
    '/public/check-in',
    createRateLimiter(publicRateLimit, 'Too many check-ins from this connection. Please wait.'),
    async (request, response) => {
      const body = parseRequestInput(checkInSchema, request.body);
      const session = await database.checkInSession.findFirst({ where: openAt(currentTime()) });
      if (session === null) {
        throw new AppError('conflict', NOT_OPEN_MESSAGE);
      }
      try {
        await database.checkIn.create({
          data: {
            sessionId: session.id,
            name: body.name,
            phone: body.phone,
            isFirstTimeVisitor: body.firstTimeVisitor,
          },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
      }
      response.status(201).json({ received: true, serviceName: session.serviceName });
    },
  );

  // The code to print and put up in the church. High error correction, so a
  // scuffed or partly covered printout still scans.
  router.get('/check-in-qr', ...canViewAttendance, async (_request, response) => {
    const svg = await QRCode.toString(checkInUrl, {
      type: 'svg',
      errorCorrectionLevel: 'H',
      margin: 4,
    });
    response.type('image/svg+xml').send(svg);
  });

  router.get('/check-in-sessions', ...canViewAttendance, async (request, response) => {
    const query = parseRequestInput(pageQuerySchema, request.query);
    const [sessions, totalElements] = await Promise.all([
      database.checkInSession.findMany({
        orderBy: [{ serviceDate: 'desc' }, { createdAt: 'desc' }],
        ...toSkipTake(query),
      }),
      database.checkInSession.count(),
    ]);
    response.json({
      ...buildPage(await Promise.all(sessions.map(toSessionResponse)), totalElements, query),
      checkInUrl,
    });
  });

  // Opens today's check-in for a service, or reopens it. Only one is open at a
  // time, because the printed code cannot say which service was meant.
  router.post('/check-in-sessions', ...canManageAttendance, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const input = parseRequestInput(openSessionSchema, request.body);
    const now = currentTime();
    const serviceDate = toCalendarDate(todayInAccra(now));
    const closesAt = new Date(now.getTime() + input.durationMinutes * MILLISECONDS_PER_MINUTE);

    const session = await database.$transaction(async (transaction) => {
      const alreadyOpen = await transaction.checkInSession.findFirst({ where: openAt(now) });
      if (alreadyOpen !== null) {
        throw new AppError(
          'conflict',
          `Check-in is already open for ${alreadyOpen.serviceName}. Close it first.`,
        );
      }
      const opened = await transaction.checkInSession.upsert({
        where: { serviceName_serviceDate: { serviceName: input.serviceName, serviceDate } },
        create: { serviceName: input.serviceName, serviceDate, closesAt, openedById: actorId },
        update: { closesAt, closedAt: null, openedById: actorId },
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.CHECK_IN_OPENED,
        entityType: 'check_in_session',
        entityId: opened.id,
        details: { serviceName: opened.serviceName, date: formatCalendarDate(opened.serviceDate) },
      });
      return opened;
    });
    response.status(201).json({ ...(await toSessionResponse(session)), checkInUrl });
  });

  router.put('/check-in-sessions/:id/close', ...canManageAttendance, async (request, response) => {
    const actorId = getAuthentication(request).userId;
    const { id } = parseRequestInput(idParamsSchema, request.params);
    const session = await database.$transaction(async (transaction) => {
      const existing = await transaction.checkInSession.findUnique({ where: { id } });
      if (existing === null) {
        throw new AppError('not_found', SESSION_NOT_FOUND);
      }
      if (existing.closedAt !== null) {
        return existing;
      }
      const closed = await transaction.checkInSession.update({
        where: { id },
        data: { closedAt: currentTime() },
      });
      await recordAuditEntry(transaction, {
        actorId,
        action: AuditAction.CHECK_IN_CLOSED,
        entityType: 'check_in_session',
        entityId: id,
        details: { serviceName: closed.serviceName },
      });
      return closed;
    });
    response.json(await toSessionResponse(session));
  });

  router.get(
    '/check-in-sessions/:id/check-ins',
    ...canViewAttendance,
    async (request, response) => {
      const { id } = parseRequestInput(idParamsSchema, request.params);
      const query = parseRequestInput(pageQuerySchema, request.query);
      if ((await database.checkInSession.findUnique({ where: { id } })) === null) {
        throw new AppError('not_found', SESSION_NOT_FOUND);
      }
      const [checkIns, totalElements] = await Promise.all([
        database.checkIn.findMany({
          where: { sessionId: id },
          orderBy: [{ createdAt: 'asc' }],
          ...toSkipTake(query),
        }),
        database.checkIn.count({ where: { sessionId: id } }),
      ]);
      response.json(
        buildPage(
          checkIns.map((checkIn) => ({
            id: checkIn.id,
            name: checkIn.name,
            phone: checkIn.phone,
            firstTimeVisitor: checkIn.isFirstTimeVisitor,
            checkedInAt: checkIn.createdAt.toISOString(),
          })),
          totalElements,
          query,
        ),
      );
    },
  );

  return router;
}
