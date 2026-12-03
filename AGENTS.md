# Agent guide

Instructions for AI coding agents (Claude Code, Codex, Cursor and others) working in this repository.
Human contributors follow the same rules.

## What this is

The Express + Prisma + PostgreSQL API for The Love Citadel International Church: the public website
(no sign-in) and the internal Church Management System (staff sign-in). The frontend is the sibling
`love_citadel_church` repository; its `docs/` folder holds the PRD, the decisions log and the TODO
list, which apply here too. The layout follows the Best Teach backend.

## Commands

```sh
docker compose up -d     # Postgres on localhost:54330 (dev and test databases)
npm run db:deploy        # apply migrations to the dev database
npm run db:seed          # 8 departments, finance categories, optional first System Admin
npm run dev              # API on http://localhost:8080 (the frontend's Vite proxy points here)
npm run check            # format check, lint, typecheck, build, tests: what CI runs
npm test                 # integration tests against love_citadel_test
npm run db:migrate -- --name <change>   # after editing prisma/schema.prisma
```

## Architecture

- `src/app.ts` builds the Express app from injected dependencies and never listens.
  `src/server.ts` is the only entry point with side effects.
- Feature code lives in `src/modules/<feature>/`, one folder per backend module (`members`,
  `attendance`, `departments`...). A module exports a `create<Feature>Router(...)` factory that
  receives its dependencies as arguments; there are no global singletons.
- Every API route is under `/api` (the frontend proxy forwards `/api/...` unchanged). `/health` is not.
- `src/http/` holds the error format (`AppError`), `parseRequestInput`, and the Spring-style `Page`.
- `src/modules/auth/authentication.ts` is the **only** way to protect a route:
  `authenticate`, then `requirePermission('members.manage')`. Read the caller with
  `getAuthentication(request)`.
- `src/modules/auth/permissions.ts` is the PRD section 6 matrix. The frontend's
  `src/utils/permissions.ts` is a copy for the UI only: change both together.
- Every database table is in the `app` Postgres schema (`@@schema("app")`), never `public`.

## Rules that are easy to get wrong

- **This API is the security.** The frontend hides buttons for convenience only. Every route checks
  its permission here. Deny by default.
- **The role comes from the database on every request**, never from the token.
- **No public registration.** Only users with `users.manage` (Pastor, System Admin) create accounts.
  A new person gets a set-password link; nobody else sees or sets their password. Accounts are
  deactivated, never deleted.
- **Never reveal whether an email has an account.** Sign-in failures all get the same message.
- **Every change to people or records writes `audit_log_entries` in the same transaction.** The log
  is append-only, enforced by a trigger.
- **Money is whole pesewas** (`Int`). Finance entries are append-only: a correction is a reversal
  entry. "Net Financial Movement" is never called a bank balance.
- **Attendance is aggregate only**: first-time visitors are part of the total, one record per
  service and date, corrections keep the old figures with a reason.
- **QR check-ins are the one per-person attendance data** (decided 2026-12-03): name and phone,
  readable only with `attendance.view`, never logged, never revealed by a public route. They do not
  write the attendance record; staff enter that head count as before.
- **Public endpoints return published content only** and take no parameter that widens visibility.
- **Prayer requests are private.** Never log their text.
- Phone numbers are stored `+233...` (`lib/ghana-phone.ts`). Dates are Africa/Accra
  (`lib/calendar-date.ts`).
- JSON shapes match the frontend's `src/types/*.ts`. Errors are `{ code, message, details? }` and
  `message` is shown to people.

## Code standards

- No abbreviations in names: `response`, not `res`. Names say what the thing is.
- No `any`, and no `as` casts (`as const` is fine). ESLint enforces both.
- `??` for defaults, never `||`.
- Validate at the boundary with Zod. Throw `AppError` for every client-facing failure.
- Comments explain _why_, never _what_. No commented-out code or TODOs.

## Definition of done

1. `npm run check` passes.
2. New behaviour has a test that fails without the change.
3. Schema changes have a migration; hand-written SQL has a test in `test/database-constraints.test.ts`.
4. New environment variables are in `src/config/environment.ts`, `.env.example` and the README.
5. The README API table matches what exists.

## Do not

- Do not lower `min-release-age` in `.npmrc`.
- Do not edit a migration that has been applied anywhere shared. Add a new one.
- Do not commit `.env` files or secrets.
- Do not commit or push unless asked.
