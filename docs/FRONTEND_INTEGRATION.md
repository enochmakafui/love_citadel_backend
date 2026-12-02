# Frontend integration guide

How the `love_citadel_church` frontend talks to this API. Everything here was read from the code
in this repository, so it matches what is deployed. The README has the one-line-per-route table;
this document adds the request and response shapes, the auth flow and the traps.

- **Live API:** `https://love-citadel-backend.onrender.com`
- **Every route is under `/api`** except `GET /health`.
- **JSON in, JSON out.** Send `Content-Type: application/json`. Bodies over 100 KB are refused.
  There are no file uploads: pictures and receipts are Google Drive links (see
  [Pictures and receipts](#7-pictures-and-receipts-google-drive-links)).

## 1. Read this first: production notes

These come from how the API is deployed, and they decide whether sign-in survives a page reload.

### 1.1 The browser must see one origin (the `/api` proxy)

The frontend and the API are on different sites in production (for example `*.vercel.app` and
`onrender.com`). Two things then break at once:

| What                                                                                | Why it breaks cross-site                                                                       |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The refresh cookie `lc_refresh` is `HttpOnly; SameSite=Strict; Path=/api/auth`      | Browsers never send a `SameSite=Strict` cookie on a cross-site request, so reload-login fails. |
| CORS answers with an origin allowlist but **no** `Access-Control-Allow-Credentials` | `fetch(..., { credentials: 'include' })` is rejected by the browser.                           |

**Already done:** the frontend repo has a `vercel.json` that forwards `/api/*` to Render (and
falls back to `index.html` for client routes). Keep it; without it sign-in will not survive a
reload. The rest of this subsection explains why, and how to do the same on another host.

**The fix needs no backend change:** make the browser talk to your own host, and let that host
forward `/api/*` to Render. Then the cookie, CORS and images are all same-origin, exactly like the
Vite dev proxy.

- Vercel: in `vercel.json`, `{ "rewrites": [{ "source": "/api/:path*", "destination": "https://love-citadel-backend.onrender.com/api/:path*" }] }`
- Netlify: in `_redirects`, `/api/*  https://love-citadel-backend.onrender.com/api/:status=200`
  (the `200` makes it a proxy rather than a redirect)
- Render Static Site: add a Rewrite rule `/api/*` → `https://love-citadel-backend.onrender.com/api/*`

Then keep calling relative URLs: `fetch('/api/members')`. Do not hard-code the Render URL in the
app. Use `VITE_API_BASE_URL` only if it is empty in production and local dev.

Also: `CORS_ALLOWED_ORIGINS` on Render must list the frontend origin (comma separated, no trailing
slash) for any call that is not proxied.

### 1.2 Pictures and receipts are Google Drive links

The API stores no files. Staff upload to the church's Google Drive themselves, share the file as
**"Anyone with the link: Viewer"**, and paste the share link into the form. The API validates the
link, saves a normalised form of it, and the website loads the picture directly from Google.
Details in [section 7](#7-pictures-and-receipts-google-drive-links).

### 1.3 New staff cannot receive their set-password email yet

No email provider is configured. In production the link is **not sent and not logged**. Creating
a staff account therefore succeeds (`201`) but the person gets nothing. Until email is set up, the
developer has to create the first accounts with `npm run db:seed` (it prints a set-password link)
and pass links on by hand.

## 2. Conventions

### Errors

Every error has the same flat body. Show `message` to people as-is; it is written for them.

```json
{
  "code": "validation_failed",
  "message": "email: Enter a valid email address.",
  "details": { "issues": [{ "path": "email", "message": "Enter a valid email address." }] }
}
```

| `code`                | HTTP | Meaning                                                                                            |
| --------------------- | ---- | -------------------------------------------------------------------------------------------------- |
| `validation_failed`   | 400  | Bad input. `details.issues[]` names each field (`path`, `message`).                                |
| `unauthenticated`     | 401  | Missing, expired or revoked token. Try refresh once, then sign in.                                 |
| `forbidden`           | 403  | Signed in, but the role lacks the permission.                                                      |
| `not_found`           | 404  | No such record, or an unknown route.                                                               |
| `conflict`            | 409  | Duplicate (department name, attendance for same service + date, email, an entry already reversed). |
| `payload_too_large`   | 413  | Body too big.                                                                                      |
| `rate_limited`        | 429  | Too many attempts. Show `message`; do not retry in a loop.                                         |
| `service_unavailable` | 503  | Feature not set up (member photo upload) or the database is down.                                  |
| `internal_error`      | 500  | Our fault. Show a generic message.                                                                 |

For forms, map `details.issues[].path` to the field. Paths are dotted (`departmentIds.0`).
`details` is absent on non-validation errors.

### Pagination (Spring-style, zero-based)

List routes that return a page take `?page=0&size=20` (`size` 1–100) and answer:

```ts
type Page<T> = {
  content: T[];
  totalElements: number;
  totalPages: number;
  number: number;
  size: number;
};
```

Routes that are **not** paged return a plain array: departments, attendance, events,
announcements, sermons, users, finance categories, gallery albums, member history.

### Formats

| Thing    | Format                                                                                       |
| -------- | -------------------------------------------------------------------------------------------- |
| ids      | UUID strings                                                                                 |
| dates    | `"YYYY-MM-DD"`, Africa/Accra calendar days, no time zone shifting (do not `new Date()` them) |
| times    | `"HH:mm"` 24-hour                                                                            |
| instants | ISO 8601 UTC (`createdAt`, `updatedAt`, `publishedAt`); convert for display                  |
| money    | **whole pesewas** (integer). GH₵ 12.50 is `1250`. Never send decimals                        |
| phones   | send any common form (`024 123 4567`, `+233 24…`); stored and returned as `+233241234567`    |

### Request bodies are strict about missing keys

A field typed `string | null` must be **present**: send `null`, not omit it. Blank strings in
optional text fields are stored as `null`. Unknown extra keys are ignored.

## 3. Authentication

Token model: a short-lived **access token** (JWT, 8 hours, never longer) kept **in memory only**,
plus an `HttpOnly` **refresh cookie** the browser handles by itself.

1. `POST /api/auth/login` with `{ email, password }` → `{ accessToken, user }` and the cookie is set.
2. Send `Authorization: Bearer <accessToken>` on every protected call.
3. On a page reload the token is gone. Call `POST /api/auth/refresh` (no body, cookie only) →
   a new `{ accessToken, user }`. Do this once at app start before rendering protected routes.
4. A refresh does **not** extend the session. After 8 hours from login, staff sign in again.
5. `POST /api/auth/logout` (Bearer) → `204`, ends the session on the server at once.

```ts
type AuthUser = {
  id: string;
  fullName: string;
  email: string;
  role: 'PASTOR' | 'SECRETARY' | 'TREASURER' | 'MEDIA_HEAD' | 'DEPARTMENT_LEADER' | 'SYSTEM_ADMIN';
  extraPermissions: Permission[];
};
```

The API **does not return a permissions list**. The frontend computes it from `role` +
`extraPermissions` using its copy of the matrix (`src/utils/permissions.ts`, see
[section 5](#5-roles-and-permissions)). Hiding a button is for convenience only; the API checks
every call and answers `403` regardless.

The role is read from the database on every request. If someone's role changes or they are
deactivated, their next call reflects it (a deactivated person gets `401`).

### Recommended fetch wrapper

Refresh on `401`, once, and share one in-flight refresh so parallel calls do not race. The
refresh cookie rotates on every use, so two simultaneous refreshes would invalidate each other.

```ts
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;

async function refresh(): Promise<boolean> {
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
    .then(async (response) => {
      if (!response.ok) return false;
      const body = await response.json();
      accessToken = body.accessToken;
      return true;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const send = () =>
    fetch(path, {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init.headers,
      },
    });
  let response = await send();
  if (response.status === 401 && !path.startsWith('/api/auth/') && (await refresh())) {
    response = await send();
  }
  if (response.status === 204) return undefined as T;
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.message), body); // { code, message, details }
  return body as T;
}
```

On login and set-password failures the message is deliberately the same for every cause
(`The email or password is not correct.`): never try to tell the user which part was wrong.

### Auth routes

| Route                         | Body                  | Success                     | Notes                                                                                                                                                                                                                 |
| ----------------------------- | --------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/auth/login`        | `{ email, password }` | `200 { accessToken, user }` | 10 attempts / 15 min per IP. Email is case-insensitive.                                                                                                                                                               |
| `POST /api/auth/refresh`      | none (cookie)         | `200 { accessToken, user }` | `401` clears the cookie: go to the sign-in page. 120 / 15 min.                                                                                                                                                        |
| `POST /api/auth/logout`       | none                  | `204`                       | Bearer required.                                                                                                                                                                                                      |
| `GET /api/auth/me`            | none                  | `200 AuthUser`              | Bearer required.                                                                                                                                                                                                      |
| `POST /api/auth/set-password` | `{ token, password }` | `204`                       | `token` comes from the emailed link `…/set-password?token=…`. Password ≥ the minimum length (the error message says it). One use only; signs out the person's other sessions. 10 / 15 min. Then send them to sign in. |

## 4. Public website endpoints (no sign-in)

No token. They return **published content only**; no parameter can widen that. All `limit`
parameters are 1–50, default 20.

| Route                              | Query                                     | Response                 |
| ---------------------------------- | ----------------------------------------- | ------------------------ |
| `GET /api/public/events`           | `when=upcoming\|past` (required), `limit` | `PublicEvent[]`          |
| `GET /api/public/announcements`    | `limit`                                   | `PublicAnnouncement[]`   |
| `GET /api/public/sermons`          | `limit`                                   | `PublicSermon[]`         |
| `GET /api/public/gallery`          | `limit`                                   | `PublicPhoto[]`          |
| `POST /api/public/prayer-requests` | body below                                | `201 { received: true }` |
| `POST /api/public/contact`         | body below                                | `201 { received: true }` |

```ts
type PublicEvent = {
  id: string;
  title: string;
  description: string;
  category: string | null;
  startDate: string;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  venue: string;
  imageUrl: string | null;
};
type PublicAnnouncement = {
  id: string;
  title: string;
  content: string;
  imageUrl: string | null;
  publishedAt: string | null;
};
type PublicSermon = {
  id: string;
  title: string;
  preacher: string | null;
  preachedOn: string;
  platform: 'YOUTUBE' | 'FACEBOOK';
  url: string;
  isLivestream: boolean;
};
type PublicPhoto = {
  id: string;
  imageUrl: string;
  thumbnailUrl: string | null;
  caption: string | null;
  album: string | null;
};
```

`upcoming` is sorted soonest first and stays upcoming through the event's last day; `past` is
newest first. Sermons are links only: open `url` or embed from it, there is no video file.

**Prayer request** body (private; only the Pastor reads it):
`{ name: string | null, contact: string | null, request: string (3–2000), anonymous: boolean }`.
When `anonymous` is `true` the server drops `name` and `contact` even if sent.

**Contact** body:
`{ name: string (2–120), email: string | null, phone: string | null, subject: string (2–150), message: string (3–2000) }`.

Both forms share a limit of **5 per hour per IP** (`429`, message is ready to show).

## 5. Roles and permissions

`GET` and write routes below say which permission they need. A role holds these:

| Permission             | Pastor | Secretary | Treasurer | Media Head | Dept Leader | System Admin |
| ---------------------- | :----: | :-------: | :-------: | :--------: | :---------: | :----------: |
| `dashboard.view`       |   ✓    |     ✓     |     ✓     |     ✓      |      ✓      |      ✓       |
| `members.view`         |   ✓    |     ✓     |           |            |             |              |
| `members.manage`       |        |     ✓     |           |            |             |              |
| `members.import`       |        |     ✓     |           |            |             |              |
| `attendance.view`      |   ✓    |     ✓     |           |            |             |              |
| `attendance.manage`    |        |     ✓     |           |            |             |              |
| `departments.view`     |   ✓    |     ✓     |           |            |   ✓ (own)   |              |
| `departments.manage`   |        |     ✓     |           |            |             |              |
| `finance.view`         |   ✓    |           |     ✓     |            |             |              |
| `finance.record`       |        |           |     ✓     |            |             |              |
| `announcements.manage` |   ✓    |     ✓     |           |            |             |              |
| `events.manage`        |   ✓    |     ✓     |           |            |             |              |
| `siteContent.manage`   |   ✓    |     ✓     |           |            |             |              |
| `gallery.manage`       |        |           |           |     ✓      |             |              |
| `prayerRequests.view`  |   ✓    |           |           |            |             |              |
| `reports.view`         |   ✓    |     ✓     |     ✓     |            |             |              |
| `users.manage`         |   ✓    |           |           |            |             |      ✓       |
| `audit.view`           |   ✓    |           |           |            |             |      ✓       |
| `config.manage`        |        |           |           |            |             |      ✓       |

`extraPermissions` on the user adds individual permissions on top of the role. If this table and
`src/utils/permissions.ts` ever differ, **the API's `src/modules/auth/permissions.ts` wins**.

A **Department Leader** only sees the departments whose leader is their linked member record; if
none is linked they see an empty list.

## 6. Staff endpoints

All need `Authorization: Bearer …`. A missing token is `401`; a missing permission is `403`
(`You do not have permission to do this.`).

### Dashboard: `GET /api/reports/dashboard` (`dashboard.view`)

Returns an object with **only the sections the role may see**. Check for a key before rendering;
never assume it exists.

```ts
type DashboardSummary = {
  members?: { total: number; newThisMonth: number; byCategory: Record<MembershipCategory, number> };
  departments?: {
    total: number;
    active: number;
    list: { id: string; name: string; memberCount: number }[];
  };
  attendance?: {
    recent: { date: string; serviceName: string; total: number; firstTimeVisitors: number }[];
  };
  events?: {
    upcoming: {
      id: string;
      title: string;
      startDate: string;
      startTime: string | null;
      venue: string;
    }[];
  };
  finance?: { incomePesewas: number; expensePesewas: number }; // this month
  users?: { total: number; active: number };
};
```

### Members

| Route                          | Permission       | Notes                                                                                                            |
| ------------------------------ | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GET /api/members`             | `members.view`   | `?search&category&departmentId&page&size` → `Page<Member>`. `search` matches name, phone, email. Sorted by name. |
| `POST /api/members`            | `members.manage` | `MemberInput` → `201 Member`                                                                                     |
| `PUT /api/members/:id`         | `members.manage` | Full `MemberInput` (not a patch) → `Member`. Each changed field is written to the member's history.              |
| `GET /api/members/:id/history` | `members.view`   | `MemberHistoryEntry[]`, newest first                                                                             |
| `POST /api/members/:id/photo`  | `members.manage` | Always `503` for now ("Photo uploads are not set up yet"). Save the member without a photo and show the message. |

```ts
type MembershipCategory = 'FULL_MEMBER' | 'NEW_CONVERT' | 'INACTIVE';
type MemberInput = {
  fullName: string; // 2–120
  gender: 'MALE' | 'FEMALE';
  dateOfBirth: string | null;
  phone: string | null;
  email: string | null;
  address: string | null; // ≤300
  occupation: string | null; // ≤120
  maritalStatus: 'SINGLE' | 'MARRIED' | 'WIDOWED' | 'DIVORCED' | null;
  dateJoined: string; // required
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  category: MembershipCategory;
  departmentIds: string[]; // ids from GET /api/departments, ≤20, may be []
};
type Member = Omit<MemberInput, 'departmentIds'> & {
  id: string;
  departments: { id: string; name: string }[];
  photoUrl: string | null;
};
type MemberHistoryEntry = {
  id: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  changedBy: string;
  changedAt: string;
};
```

Removing a member from a department also clears them as that department's leader.

### Member import (spreadsheet)

`POST /api/members/import` (`members.import`). Read the CSV in the browser, turn each row into a
`MemberInput`-shaped object, and send it **twice**:

1. `{ rows, confirm: false }` → preview, nothing saved.
2. `{ rows, confirm: true }` → saves every `ready` row and skips the rest.

`rows` is 1–2000 objects. `departmentIds` must already be **UUIDs**: map the sheet's department
names to ids using `GET /api/departments` first. (The server's message says "use department
names", but it can only validate ids.) Duplicates (same phone or email as an existing member or an
earlier row) and invalid rows are skipped, never overwritten.

```ts
type ImportResult = {
  rows: {
    row: number;
    fullName: string;
    status: 'ready' | 'duplicate' | 'invalid';
    messages: string[];
  }[]; // row is 1-based
  readyCount: number;
  duplicateCount: number;
  invalidCount: number;
  createdCount: number; // 0 on a preview
};
```

### Departments

| Route                              | Permission           | Notes                                                                     |
| ---------------------------------- | -------------------- | ------------------------------------------------------------------------- |
| `GET /api/departments`             | `departments.view`   | `Department[]` by name; leaders see only their own                        |
| `GET /api/departments/:id/members` | `departments.view`   | `{ id, fullName, phone }[]`                                               |
| `POST /api/departments`            | `departments.manage` | `DepartmentInput` → `201`. `leaderMemberId` must be `null` on create      |
| `PUT /api/departments/:id`         | `departments.manage` | `DepartmentInput`; the leader must already be a member of this department |

```ts
type DepartmentInput = {
  name: string /* 2–80 */;
  description: string /* ≤500, "" allowed */;
  leaderMemberId: string | null;
  active: boolean;
};
type Department = {
  id: string;
  name: string;
  description: string;
  leaderMemberId: string | null;
  leaderName: string | null;
  memberCount: number;
  active: boolean;
};
```

A duplicate name is `409`. There is no delete: set `active: false`.

### Attendance (head counts only)

| Route                     | Permission          | Notes                                                                            |
| ------------------------- | ------------------- | -------------------------------------------------------------------------------- |
| `GET /api/attendance`     | `attendance.view`   | `?serviceName&from&to` (dates), newest first, not paged                          |
| `POST /api/attendance`    | `attendance.manage` | `AttendanceInput` → `201`. **One record per service + date**, else `409`         |
| `PUT /api/attendance/:id` | `attendance.manage` | `AttendanceInput & { reason }` (3–300). The old figures are kept with the reason |

```ts
type AttendanceInput = {
  serviceName: string;
  date: string;
  total: number;
  firstTimeVisitors: number;
  notes: string | null;
};
type AttendanceRecord = {
  id: string;
  serviceName: string;
  date: string;
  total: number;
  firstTimeVisitors: number;
  notes: string | null;
  recordedBy: string;
  corrected: boolean;
};
```

`firstTimeVisitors` is **part of** `total`, so it cannot exceed it. Dates cannot be in the future.
There is no per-person attendance.

### Finance (append-only)

| Route                                   | Permission       | Notes                                                       |
| --------------------------------------- | ---------------- | ----------------------------------------------------------- |
| `GET /api/finance/categories`           | `finance.view`   | active categories `{ id, name, kind }[]`                    |
| `GET /api/finance/entries`              | `finance.view`   | `?from&to&kind&categoryId&page&size` → `Page<FinanceEntry>` |
| `GET /api/finance/summary`              | `finance.view`   | `?from&to`                                                  |
| `POST /api/finance/entries`             | `finance.record` | `FinanceEntryInput` → `201 FinanceEntry`                    |
| `POST /api/finance/entries/:id/reverse` | `finance.record` | `{ reason }` (3–300) → `201` the reversal entry             |

```ts
type FinanceEntryInput = {
  kind: 'INCOME' | 'EXPENSE';
  categoryId: string; // must be an active category of the same kind
  amountPesewas: number; // integer ≥ 1
  entryDate: string; // not in the future
  description: string; // ≤500, "" allowed
  receiptUrl: string | null; // a Google Drive share link (see section 7)
};
type FinanceEntry = {
  id: string;
  kind: 'INCOME' | 'EXPENSE';
  categoryId: string;
  categoryName: string;
  amountPesewas: number;
  entryDate: string;
  description: string;
  receiptUrl: string | null;
  recordedBy: string;
  createdAt: string;
  reversesEntryId: string | null; // set on a reversal entry
  reversedByEntryId: string | null; // set on an entry that was reversed
};
type FinanceSummary = {
  incomePesewas: number;
  expensePesewas: number;
  netMovementPesewas: number;
  byCategory: {
    categoryId: string;
    name: string;
    kind: 'INCOME' | 'EXPENSE';
    totalPesewas: number;
  }[];
};
```

There is **no edit and no delete**. A mistake is corrected with a reversal, which keeps the
original visible, can be done once per entry, and cannot itself be reversed (`409`/`400`). Show
reversed pairs clearly. Label `netMovementPesewas` **"Net Financial Movement"**, never "balance".

### Events, announcements, sermons (content for the public site)

Each has the same four routes: `GET /api/<x>` (list, not paged, includes drafts), `POST`
(→ `201`), `PUT /api/<x>/:id` (full body), `DELETE /api/<x>/:id` (→ `204`).

| Resource      | Path                 | Permission             |
| ------------- | -------------------- | ---------------------- |
| Events        | `/api/events`        | `events.manage`        |
| Announcements | `/api/announcements` | `announcements.manage` |
| Sermons       | `/api/sermons`       | `siteContent.manage`   |

```ts
type EventInput = {
  title: string;
  description: string /* ≤4000 */;
  category: string | null;
  startDate: string;
  endDate: string | null /* ≥ startDate */;
  startTime: string | null;
  endTime: string | null /* needs a startTime */;
  venue: string;
  imageUrl: string | null /* a Google Drive share link (section 7) */;
  isPublished: boolean;
};
type StaffEvent = EventInput & { id: string; createdBy: string; updatedAt: string };

type AnnouncementInput = {
  title: string;
  content: string;
  imageUrl: string | null /* folder=announcements */;
  isPublic: boolean; // false = internal, never on the website
  isPublished: boolean; // false = draft
};
type StaffAnnouncement = {
  id: string;
  title: string;
  content: string;
  imageUrl: string | null;
  isPublic: boolean;
  isPublished: boolean;
  publishedAt: string | null;
  createdBy: string;
  updatedAt: string;
};

type SermonInput = {
  title: string;
  preacher: string | null;
  preachedOn: string;
  url: string; // https YouTube or Facebook link only; platform is detected from it
  isLivestream: boolean;
  isPublished: boolean;
};
type StaffSermon = SermonInput & { id: string; platform: 'YOUTUBE' | 'FACEBOOK' };
```

Drafts stay private. An announcement reaches the website only when `isPublic` **and** published.
Publishing stamps `publishedAt` once; editing keeps the date; unpublishing clears it.
Replacing or deleting a record removes its old uploaded image from the server.

### Gallery

| Route                     | Permission       | Notes                                                              |
| ------------------------- | ---------------- | ------------------------------------------------------------------ |
| `GET /api/gallery`        | `gallery.manage` | `?album&page&size` → `Page<StaffGalleryPhoto>`                     |
| `GET /api/gallery/albums` | `gallery.manage` | `string[]` of album names                                          |
| `POST /api/gallery`       | `gallery.manage` | `{ imageUrl, caption, album, isPublished }` → `201`                |
| `PUT /api/gallery/:id`    | `gallery.manage` | `{ caption, album, isPublished }` (the image itself cannot change) |
| `DELETE /api/gallery/:id` | `gallery.manage` | `204`; the file stays in Drive                                     |

`imageUrl` is the photo's Google Drive share link (required). The API saves it as an `<img>` address and
works out `thumbnailUrl` (a 400px version for the grid) itself, so send only one link.
`StaffGalleryPhoto = { id, imageUrl, thumbnailUrl, caption, album, isPublished, uploadedBy, createdAt }`.

### Prayer requests (Pastor only)

| Route                               | Notes                                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /api/prayer-requests`          | `?status=unread\|all` (default `unread`), `page`, `size` → `Page` **plus `unreadCount`** |
| `PUT /api/prayer-requests/:id/read` | marks read, returns the item; safe to repeat                                             |

```ts
type StaffPrayerRequest = {
  id: string;
  name: string | null;
  contact: string | null;
  request: string;
  isAnonymous: boolean;
  createdAt: string;
  readAt: string | null;
};
```

Never put request text in analytics, error reports or `console.log`.

### Users and roles (`users.manage`: Pastor, System Admin)

| Route                  | Notes                                                                                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/users`       | `StaffUser[]` by name                                                                                                                                                                    |
| `POST /api/users`      | `{ fullName, email, role }` → `201 StaffUser`; the person is emailed a set-password link (see [1.3](#13-new-staff-cannot-receive-their-set-password-email-yet)). Duplicate email → `409` |
| `PATCH /api/users/:id` | `{ role?, active? }` (at least one). Not yourself (`403`). `active: false` signs them out everywhere at once                                                                             |

```ts
type StaffUser = {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  active: boolean;
  lastSignInAt: string | null;
};
```

There is no public registration and no delete; deactivate instead. Nobody but the person sets
their own password.

### Reports

| Route                         | Permission                               | Response   |
| ----------------------------- | ---------------------------------------- | ---------- |
| `GET /api/reports/attendance` | `reports.view` **and** `attendance.view` | `?from&to` |
| `GET /api/reports/members`    | `reports.view` **and** `members.view`    |            |

A Treasurer has `reports.view` but neither of the above, so these two are `403` for them; their
reports come from `/api/finance/summary`. Build spreadsheet exports in the browser from this data.

```ts
type AttendanceReport = {
  records: { date: string; serviceName: string; total: number; firstTimeVisitors: number }[]; // oldest first
  totals: { records: number; averageAttendance: number; firstTimeVisitors: number };
  byService: {
    serviceName: string;
    records: number;
    averageAttendance: number;
    highestAttendance: number;
    firstTimeVisitors: number;
  }[];
};
type MembersReport = {
  total: number;
  byCategory: Record<MembershipCategory, number>;
  byDepartment: { departmentId: string; name: string; memberCount: number }[];
  joinedPerMonth: { month: string /* YYYY-MM, last 12, oldest first */; joined: number }[];
};
```

### Audit log (`audit.view`: Pastor, System Admin)

`GET /api/audit-logs?action&entityType&page&size` → `Page<AuditLogEntry>`, newest first. Read-only.

```ts
type AuditLogEntry = {
  id: string;
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: string;
  actorName: string | null; // null for things done without a signed-in person (setting a password)
  details: Record<string, unknown>;
  createdAt: string;
};
```

`action`: `SIGNED_IN`, `USER_CREATED`, `USER_ROLE_CHANGED`, `USER_ACTIVATED`, `USER_DEACTIVATED`,
`PASSWORD_SET`, `MEMBER_REGISTERED`, `MEMBER_UPDATED`, `DEPARTMENT_CREATED`, `DEPARTMENT_UPDATED`,
`ATTENDANCE_RECORDED`, `ATTENDANCE_CORRECTED`, `MEMBERS_IMPORTED`, `EVENT_CREATED|UPDATED|DELETED`,
`ANNOUNCEMENT_CREATED|UPDATED|DELETED`, `FINANCE_ENTRY_RECORDED`, `FINANCE_ENTRY_REVERSED`,
`SERMON_CREATED|UPDATED|DELETED`, `GALLERY_PHOTO_UPLOADED|UPDATED|DELETED`, `PRAYER_REQUEST_MARKED_READ`.
`entityType`: `user`, `member`, `member_import`, `department`, `attendance_record`, `event`,
`announcement`, `finance_entry`, `sermon`, `gallery_photo`, `prayer_request`.

## 7. Pictures and receipts (Google Drive links)

There is no upload endpoint. The admin keeps files in the church's Google Drive and the forms ask
for a **link**.

**What the admin does:** upload the file to Drive, then right-click it, choose **Share**, set
General access to **"Anyone with the link"** (Viewer), choose **Copy link**, and paste it into the
form. Show these steps next to every link field. A file that is not shared this way saves fine but
shows as a broken picture to visitors.

**Which fields take a link:**

| Where                 | Field        | Required |
| --------------------- | ------------ | -------- |
| Gallery photo         | `imageUrl`   | yes      |
| Event flyer           | `imageUrl`   | no       |
| Announcement image    | `imageUrl`   | no       |
| Finance entry receipt | `receiptUrl` | no       |

Send the pasted text as it is, or `null` (or an empty string) for none. These forms are all
accepted: `https://drive.google.com/file/d/<id>/view?usp=sharing`, `.../open?id=<id>`,
`.../uc?id=<id>`, and an existing `lh3.googleusercontent.com/d/<id>` address. The API **rewrites**
the link, so use the value in the response, not what you sent:

| Field                                      | Saved and returned as                                                  | How to show it                                               |
| ------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| `imageUrl` (photos, events, announcements) | `https://lh3.googleusercontent.com/d/<id>`                             | `<img src={imageUrl}>`                                       |
| gallery `thumbnailUrl`                     | `https://drive.google.com/thumbnail?id=<id>&sz=w400` (made by the API) | `<img src={thumbnailUrl ?? imageUrl}>` in grids              |
| `receiptUrl`                               | `https://drive.google.com/file/d/<id>/view`                            | a link that opens in a new tab (a viewer page, not an image) |

**Errors** (HTTP 400, show `message`):

- `Paste the Google Drive share link of the picture.` / `...of the photo.` / `...of the receipt.`:
  the text is not a link to a Drive file (another website, a typo).
- `That is a folder link. Open the file itself, choose Share, and copy its link.`: the admin
  copied a folder's link.

**Please add to the forms:**

- A live **preview** of the saved link (`<img>` of the returned `imageUrl`) right after saving, with
  an "If the picture does not appear, check the sharing is set to Anyone with the link" hint. The
  API cannot see inside Drive, so this preview is the only way the admin finds out.
- If the site sets a Content-Security-Policy, allow
  `img-src https://lh3.googleusercontent.com https://drive.google.com`.
- Deleting or replacing a record does not touch the file in Drive; the admin tidies Drive.
- Anyone who has a link can open the file. Do not put anything private in it.
- `PUT /api/gallery/:id` does not change the photo's link; to use a different file, delete the
  photo and add it again.

## 8. Quick reference

- Health check: `GET https://love-citadel-backend.onrender.com/health` → `200` when the database
  is reachable, `503` otherwise. If the Render service is on a plan that sleeps when idle, the first
  request after a quiet period can take tens of seconds: show a loading state, do not treat it as
  an error.
- Rate limits (per IP): sign-in 10 / 15 min · set-password 10 / 15 min · refresh 120 / 15 min ·
  public forms 5 / hour.
- Local development: `npm run dev` serves `http://localhost:8080`; the Vite proxy forwards `/api`.
- Enums are `UPPER_SNAKE_CASE` strings; display labels belong in the frontend.
