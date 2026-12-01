import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { MembershipCategory } from '../../generated/prisma/enums.js';
import { parseRequestInput } from '../../http/validation.js';
import {
  calendarDateSchema,
  formatCalendarDate,
  todayInAccra,
  toCalendarDate,
} from '../../lib/calendar-date.js';
import type { Database } from '../../lib/database.js';
import { requirePermission } from '../auth/authentication.js';

const periodQuerySchema = z.object({
  from: calendarDateSchema.optional(),
  to: calendarDateSchema.optional(),
});

/** 'YYYY-MM' of a calendar date. */
function monthOf(date: Date): string {
  return formatCalendarDate(date).slice(0, 7);
}

/** The last twelve months, oldest first, ending with the current one in Accra. */
function lastTwelveMonths(now: Date): string[] {
  const [yearText, monthText] = todayInAccra(now).split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  return Array.from({ length: 12 }, (_unused, index) => {
    const offset = month - 12 + index;
    const monthYear = year + Math.floor(offset / 12);
    const monthNumber = (((offset % 12) + 12) % 12) + 1;
    return `${String(monthYear)}-${String(monthNumber).padStart(2, '0')}`;
  });
}

type ReportsRouterDependencies = {
  database: Database;
  authenticate: RequestHandler;
  currentTime: () => Date;
};

/**
 * Report data (PRD 5.11). The frontend draws the tables and builds the
 * spreadsheet export from these figures. Finance figures come from
 * /finance/summary, which keeps its own permission.
 */
export function createReportsRouter(dependencies: ReportsRouterDependencies): Router {
  const { database, authenticate, currentTime } = dependencies;
  const router = Router();
  // A report shows the same data as its screen, so it needs that screen's
  // permission too: the Treasurer's reports.view covers finance only.
  const canViewAttendanceReport = [
    authenticate,
    requirePermission('reports.view'),
    requirePermission('attendance.view'),
  ];
  const canViewMembersReport = [
    authenticate,
    requirePermission('reports.view'),
    requirePermission('members.view'),
  ];

  // Attendance stays aggregate: head counts per service, never per member.
  router.get('/reports/attendance', ...canViewAttendanceReport, async (request, response) => {
    const query = parseRequestInput(periodQuerySchema, request.query);
    const records = await database.attendanceRecord.findMany({
      where: {
        serviceDate: {
          ...(query.from === undefined ? {} : { gte: toCalendarDate(query.from) }),
          ...(query.to === undefined ? {} : { lte: toCalendarDate(query.to) }),
        },
      },
      orderBy: [{ serviceDate: 'asc' }, { serviceName: 'asc' }],
    });

    const byService = new Map<
      string,
      { serviceName: string; records: number; total: number; highest: number; visitors: number }
    >();
    for (const record of records) {
      const row = byService.get(record.serviceName) ?? {
        serviceName: record.serviceName,
        records: 0,
        total: 0,
        highest: 0,
        visitors: 0,
      };
      row.records += 1;
      row.total += record.total;
      row.highest = Math.max(row.highest, record.total);
      row.visitors += record.firstTimeVisitors;
      byService.set(record.serviceName, row);
    }
    const totalAttendance = records.reduce((sum, record) => sum + record.total, 0);

    response.json({
      records: records.map((record) => ({
        date: formatCalendarDate(record.serviceDate),
        serviceName: record.serviceName,
        total: record.total,
        firstTimeVisitors: record.firstTimeVisitors,
      })),
      totals: {
        records: records.length,
        averageAttendance: records.length === 0 ? 0 : Math.round(totalAttendance / records.length),
        firstTimeVisitors: records.reduce((sum, record) => sum + record.firstTimeVisitors, 0),
      },
      byService: [...byService.values()]
        .map((row) => ({
          serviceName: row.serviceName,
          records: row.records,
          averageAttendance: Math.round(row.total / row.records),
          highestAttendance: row.highest,
          firstTimeVisitors: row.visitors,
        }))
        .sort((first, second) => second.records - first.records),
    });
  });

  router.get('/reports/members', ...canViewMembersReport, async (_request, response) => {
    const now = currentTime();
    const months = lastTwelveMonths(now);
    const firstMonthStart = toCalendarDate(`${months[0] ?? todayInAccra(now).slice(0, 7)}-01`);
    const [categoryCounts, departments, recentMembers, total] = await Promise.all([
      database.member.groupBy({ by: ['category'], _count: { _all: true } }),
      database.department.findMany({
        select: { id: true, name: true, _count: { select: { members: true } } },
        orderBy: { name: 'asc' },
      }),
      database.member.findMany({
        where: { dateJoined: { gte: firstMonthStart } },
        select: { dateJoined: true },
      }),
      database.member.count(),
    ]);

    const byCategory = Object.fromEntries(
      Object.values(MembershipCategory).map((category) => [
        category,
        categoryCounts.find((row) => row.category === category)?._count._all ?? 0,
      ]),
    );
    const joinedPerMonth = months.map((month) => ({
      month,
      joined: recentMembers.filter((member) => monthOf(member.dateJoined) === month).length,
    }));

    response.json({
      total,
      byCategory,
      byDepartment: departments
        .map((department) => ({
          departmentId: department.id,
          name: department.name,
          memberCount: department._count.members,
        }))
        .sort((first, second) => second.memberCount - first.memberCount),
      joinedPerMonth,
    });
  });

  return router;
}
