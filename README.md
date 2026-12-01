# Love Citadel backend

The API for The Love Citadel International Church: the public website and the internal Church
Management System. Express 5 + Prisma 7 + PostgreSQL, Node 24, laid out like the Best Teach backend.
The frontend is `../love_citadel_church`; its `docs/` folder has the PRD and the decisions log.

## Run it locally

```sh
npm install                 # also generates the Prisma client
cp .env.example .env        # then fill JWT_ACCESS_SECRET (openssl rand -base64 48)
docker compose up -d        # Postgres 17 on localhost:54330 (love_citadel_dev + love_citadel_test)
npm run db:deploy           # create the tables
npm run db:seed             # 8 departments, finance categories, first System Admin (see .env)
npm run dev                 # http://localhost:8080 — the frontend's `npm run dev` proxies /api here
```

The first System Admin: set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_FULL_NAME`. Locally you may also
set `SEED_ADMIN_PASSWORD`; otherwise the seed prints a set-password link.

`npm run check` runs what CI runs: format, lint, typecheck, build and the integration tests.

## Environment

| Variable               | Required | What it is                                                   |
| ---------------------- | -------- | ------------------------------------------------------------ |
| `NODE_ENV`             | yes      | `development`, `test` or `production`                        |
| `PORT`                 | yes      | 8080 locally                                                 |
| `DATABASE_URL`         | yes      | Postgres connection string; tables live in the `app` schema  |
| `CORS_ALLOWED_ORIGINS` | yes      | comma-separated browser origins                              |
| `TRUST_PROXY_HOPS`     | no       | reverse proxies in front of the API (for per-IP rate limits) |
| `JWT_ACCESS_SECRET`    | yes      | 32+ characters                                               |
| `FRONTEND_URL`         | yes      | where set-password links point                               |
| `LOG_LEVEL`            | no       | pino level, default `info`                                   |
| `UPLOADS_DIRECTORY`    | no       | folder for uploaded photos and receipts, default `uploads`   |
| `SEED_ADMIN_*`         | no       | used by `npm run db:seed` only                               |

## API

Every route is under `/api` except `/health`. Errors are `{ code, message, details? }`; `message`
is written for people. Responses match the frontend's `src/types/*.ts`.

| Method and path                         | Who (permission)       | Notes                                                      |
| --------------------------------------- | ---------------------- | ---------------------------------------------------------- |
| `GET /health`                           | anyone                 | 503 when the database is unreachable                       |
| `POST /api/auth/login`                  | anyone                 | `{email, password}` → `{accessToken, user}`; rate-limited  |
| `POST /api/auth/refresh`                | refresh cookie         | new token after a reload; same session, cookie rotated     |
| `POST /api/auth/logout`                 | signed in              | ends the session at once and clears the cookie             |
| `GET /api/auth/me`                      | signed in              |                                                            |
| `POST /api/auth/set-password`           | holder of a link       | `{token, password}`, once; rate-limited                    |
| `GET /api/users`                        | `users.manage`         | Pastor, System Admin                                       |
| `POST /api/users`                       | `users.manage`         | `{fullName, email, role}`; sends a set-password link       |
| `PATCH /api/users/:id`                  | `users.manage`         | `{role?, active?}`; not yourself                           |
| `GET /api/members`                      | `members.view`         | `?search&category&departmentId&page&size` → Page           |
| `POST /api/members`                     | `members.manage`       |                                                            |
| `PUT /api/members/:id`                  | `members.manage`       | writes one history entry per changed field                 |
| `GET /api/members/:id/history`          | `members.view`         |                                                            |
| `POST /api/members/:id/photo`           | `members.manage`       | 503 until cloud storage is chosen                          |
| `POST /api/members/import`              | `members.import`       | `{rows, confirm}`: preview, then save ready rows only      |
| `GET /api/departments`                  | `departments.view`     | Department Leaders: only the ones they lead                |
| `GET /api/departments/:id/members`      | `departments.view`     |                                                            |
| `POST /api/departments`                 | `departments.manage`   |                                                            |
| `PUT /api/departments/:id`              | `departments.manage`   | the leader must be a member of the department              |
| `GET /api/attendance`                   | `attendance.view`      | `?serviceName&from&to`, newest first                       |
| `POST /api/attendance`                  | `attendance.manage`    | 409 for a second record on the same service + date         |
| `PUT /api/attendance/:id`               | `attendance.manage`    | correction with `reason`; old figures are kept             |
| `GET /api/reports/dashboard`            | `dashboard.view`       | only the sections the role may see                         |
| `GET /api/audit-logs`                   | `audit.view`           | Page, newest first                                         |
| `GET /api/reports/attendance`           | `reports.view`         | `?from&to`; per service, aggregate only                    |
| `GET /api/reports/members`              | `reports.view`         | by category, department, joined per month                  |
| `POST /api/uploads?folder=…`            | per folder             | raw file body → `{url}`; type checked by content           |
| `GET /api/files/...`                    | anyone                 | uploaded files (random names, cached a year)               |
| `GET/POST /api/events`                  | `events.manage`        | `PUT`/`DELETE /api/events/:id`; drafts stay private        |
| `GET/POST /api/announcements`           | `announcements.manage` | `PUT`/`DELETE /:id`; internal ones never public            |
| `GET /api/finance/categories`           | `finance.view`         |                                                            |
| `GET /api/finance/entries`              | `finance.view`         | `?from&to&kind&categoryId&page&size` → Page                |
| `GET /api/finance/summary`              | `finance.view`         | income, expenses, Net Financial Movement, by category      |
| `POST /api/finance/entries`             | `finance.record`       | append-only; no future dates                               |
| `POST /api/finance/entries/:id/reverse` | `finance.record`       | `{reason}`; once per entry, keeps the original             |
| `GET/POST /api/sermons`                 | `siteContent.manage`   | `PUT`/`DELETE /:id`; YouTube/Facebook links only           |
| `GET/POST /api/gallery`                 | `gallery.manage`       | `GET /gallery/albums`, `PUT`/`DELETE /:id` (removes files) |
| `GET /api/prayer-requests`              | `prayerRequests.view`  | Pastor only; `?status=unread\|all`                         |
| `PUT /api/prayer-requests/:id/read`     | `prayerRequests.view`  | logs no prayer text                                        |
| `GET /api/public/events`                | anyone                 | `?when=upcoming\|past&limit`, published only               |
| `GET /api/public/announcements`         | anyone                 | public + published only                                    |
| `GET /api/public/sermons`               | anyone                 | YouTube/Facebook links, published only                     |
| `GET /api/public/gallery`               | anyone                 | published only                                             |
| `POST /api/public/prayer-requests`      | anyone                 | private; anonymous keeps no name; rate-limited             |
| `POST /api/public/contact`              | anyone                 | rate-limited                                               |

Uploaded files are kept on local disk in `UPLOADS_DIRECTORY` (back it up with the database) until
cloud storage is chosen; `src/lib/file-storage.ts` is the only place that changes when it is. The
"stay signed in" cookie is httpOnly, `SameSite=Strict`, limited to `/api/auth` and `Secure` in
production, so the frontend and API must be served from the same site (the frontend's `/api`
rewrite).
