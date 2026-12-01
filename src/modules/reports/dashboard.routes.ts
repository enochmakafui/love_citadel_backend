import { Router, type RequestHandler } from 'express';
import { FinanceEntryKind, MembershipCategory } from '../../generated/prisma/enums.js';
import { formatCalendarDate, todayInAccra, toCalendarDate } from '../../lib/calendar-date.js';
import type { Database } from '../../lib/database.js';
import { getAuthentication, requirePermission } from '../auth/authentication.js';
import { departmentsVisibleTo } from '../departments/departments.routes.js';

const RECENT_ATTENDANCE_COUNT = 8;
const UPCOMING_EVENT_COUNT = 5;

/** The first day of this month in Ghana, as a DATE value. */
function firstDayOfMonth(today: string): Date {
  return toCalendarDate(`${today.slice(0, 7)}-01`);
}

type DashboardRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  currentTime: () => Date;
};

/**
 * The Overview screen (PRD 5.1). Each section is built only when the signed-in
 * person may see it, and left out otherwise, so the response never carries
 * figures their role does not allow (the frontend's DashboardSummary).
 */
export function createDashboardRouter(dependencies: DashboardRouterDependencies): Router {
  const { database, authenticate, currentTime } = dependencies;
  const router = Router();

  router.get(
    '/reports/dashboard',
    authenticate,
    requirePermission('dashboard.view'),
    async (request, response) => {
      const { permissions } = getAuthentication(request);
      const today = todayInAccra(currentTime());
      const monthStart = firstDayOfMonth(today);
      const summary: Record<string, unknown> = {};

      if (permissions.has('members.view')) {
        const [total, newThisMonth, categoryCounts] = await Promise.all([
          database.member.count(),
          database.member.count({ where: { dateJoined: { gte: monthStart } } }),
          database.member.groupBy({ by: ['category'], _count: { _all: true } }),
        ]);
        const byCategory = Object.fromEntries(
          Object.values(MembershipCategory).map((category) => [
            category,
            categoryCounts.find((count) => count.category === category)?._count._all ?? 0,
          ]),
        );
        summary['members'] = { total, newThisMonth, byCategory };
      }

      if (permissions.has('departments.view')) {
        const departments = await database.department.findMany({
          where: departmentsVisibleTo(request),
          select: { id: true, name: true, isActive: true, _count: { select: { members: true } } },
        });
        summary['departments'] = {
          total: departments.length,
          active: departments.filter((department) => department.isActive).length,
          list: departments
            .map((department) => ({
              id: department.id,
              name: department.name,
              memberCount: department._count.members,
            }))
            .sort((first, second) => second.memberCount - first.memberCount),
        };
      }

      if (permissions.has('attendance.view')) {
        const recent = await database.attendanceRecord.findMany({
          orderBy: [{ serviceDate: 'desc' }, { serviceName: 'asc' }],
          take: RECENT_ATTENDANCE_COUNT,
        });
        summary['attendance'] = {
          recent: recent.map((record) => ({
            date: formatCalendarDate(record.serviceDate),
            serviceName: record.serviceName,
            total: record.total,
            firstTimeVisitors: record.firstTimeVisitors,
          })),
        };
      }

      if (permissions.has('events.manage')) {
        const upcoming = await database.event.findMany({
          where: { startDate: { gte: toCalendarDate(today) } },
          orderBy: [{ startDate: 'asc' }, { startTime: 'asc' }],
          take: UPCOMING_EVENT_COUNT,
        });
        summary['events'] = {
          upcoming: upcoming.map((event) => ({
            id: event.id,
            title: event.title,
            startDate: formatCalendarDate(event.startDate),
            startTime: event.startTime,
            venue: event.venue,
          })),
        };
      }

      if (permissions.has('finance.view')) {
        // A reversal cancels its original entry, so it counts against its kind.
        const entries = await database.financeEntry.findMany({
          where: { entryDate: { gte: monthStart } },
          select: { kind: true, amountPesewas: true, reversesEntryId: true },
        });
        const sumFor = (kind: FinanceEntryKind) =>
          entries
            .filter((entry) => entry.kind === kind)
            .reduce(
              (sum, entry) =>
                entry.reversesEntryId === null
                  ? sum + entry.amountPesewas
                  : sum - entry.amountPesewas,
              0,
            );
        summary['finance'] = {
          incomePesewas: sumFor(FinanceEntryKind.INCOME),
          expensePesewas: sumFor(FinanceEntryKind.EXPENSE),
        };
      }

      if (permissions.has('users.manage')) {
        const [total, active] = await Promise.all([
          database.user.count(),
          database.user.count({ where: { isActive: true } }),
        ]);
        summary['users'] = { total, active };
      }

      response.json(summary);
    },
  );

  return router;
}
