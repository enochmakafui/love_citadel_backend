# Frontend integration guide

How the `love_citadel_church` frontend talks to this API. Everything here was read from the code
in this repository, so it matches what is deployed. The README has the one-line-per-route table;
this document adds the request and response shapes, the auth flow and the traps.

- **Live API:** `https://love-citadel-backend.onrender.com`
- **Every route is under `/api`** except `GET /health`.
- **JSON in, JSON out.** Send `Content-Type: application/json`. Bodies over 100 KB are refused.
  There are no file uploads: pictures and receipts are Google Drive links (see
  [Pictures and receipts](#7-pictures-and-receipts-google-drive-links)).

## 0. Frontend task: replace the upload logic with Drive links (do this first)

**The API no longer has `POST /api/uploads` or `GET /api/files/...`** (they now answer `404`). The
frontend still calls them, so every picture and receipt form is broken until the changes below
are made. Pictures and receipts are now **Google Drive share links** that the admin pastes into a
text field. The API saves a normalised link and the website loads the picture straight from
Google. Read [section 7](#7-pictures-and-receipts-google-drive-links) for the exact link rules
and error messages; this section is the to-do list.

### What the admin does (show this next to every link field)

1. Upload the picture or receipt to the church's Google Drive.
2. Right-click it, choose **Share**, set General access to **Anyone with the link** (Viewer).
3. Choose **Copy link** and paste it here.

If step 2 is skipped the link saves fine but visitors see a broken picture, which is why the field
must show a preview (below).

### Files to delete

| File                                    | Why                                                                  |
| --------------------------------------- | -------------------------------------------------------------------- |
| `src/services/apiUploads.ts`            | Calls the removed `/api/uploads`.                                    |
| `src/features/uploads/useUploadFile.ts` | Wraps `uploadFile`. Delete the `uploads` folder if it is then empty. |
| `src/utils/resizeImage.ts`              | Only the upload code used it. Nothing is shrunk in the browser now.  |
| `src/ui/dashboard/ImageUploadField.tsx` | Replaced by `DriveLinkField` below.                                  |

### Files to add

**`src/utils/driveLink.ts`**: a small helper so the form can preview a link before saving. The
server is still the judge; this only gives instant feedback.

```ts
// Mirrors the server's rules (src/lib/google-drive-link.ts in the backend).
const ID = '[A-Za-z0-9_-]{10,128}';

export function parseDriveFileId(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.hostname === 'lh3.googleusercontent.com') {
    return new RegExp(`^/d/(${ID})$`).exec(url.pathname)?.[1] ?? null;
  }
  if (url.hostname !== 'drive.google.com') return null;
  const fromPath = new RegExp(`^/file/(?:u/\\d+/)?d/(${ID})(?:/|$)`).exec(url.pathname)?.[1];
  if (fromPath) return fromPath;
  const fromQuery = ['/open', '/uc', '/thumbnail'].includes(url.pathname)
    ? url.searchParams.get('id')
    : null;
  return fromQuery && new RegExp(`^${ID}$`).test(fromQuery) ? fromQuery : null;
}

export function isDriveFolderLink(link: string): boolean {
  try {
    const url = new URL(link.trim());
    return (
      url.hostname === 'drive.google.com' && /^\/drive\/(?:u\/\d+\/)?folders\//.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export const driveImageUrl = (id: string) => `https://lh3.googleusercontent.com/d/${id}`;
export const driveViewUrl = (id: string) => `https://drive.google.com/file/d/${id}/view`;
```

**`src/ui/dashboard/DriveLinkField.tsx`** (replaces `ImageUploadField`):

```ts
interface DriveLinkFieldProps {
  label: string;
  kind: 'image' | 'receipt'; // image: shows a picture. receipt: may be a PDF, so shows an "Open receipt" link
  value: string | null; // the saved link from the record, or what the admin is typing
  onChange: (link: string | null) => void; // send null when the box is empty
  required?: boolean; // true for a gallery photo
}
```

Behaviour:

- A single-line text input (placeholder `Paste the Google Drive link`), plus the three "What the
  admin does" steps as helper text (a collapsible "How do I get the link?" is fine).
- `onChange(null)` when empty. Do not trim or rewrite what they paste; the server normalises it.
- **Preview.** If `parseDriveFileId(value)` returns an id: for `kind="image"` show
  `<img src={driveImageUrl(id)}>` with `onError` text "The picture did not load. Check that
  sharing is set to Anyone with the link."; for `kind="receipt"` show a link
  `<a href={driveViewUrl(id)} target="_blank" rel="noreferrer">Open receipt</a>` (a receipt may be a
  PDF, so never put it in an `<img>`; the old `value.endsWith('.pdf')` check no longer works).
- **Instant errors**, shown with the existing `FieldError`: if `isDriveFolderLink(value)` show
  "That is a folder link. Open the file itself, choose Share, and copy its link."; else if the
  text is non-empty and `parseDriveFileId` is `null` show "Paste the Google Drive share link of
  the picture." (use "receipt" for `kind="receipt"`). Block the save button while one is showing.
- When editing an existing record the field starts with the saved value, which is already in
  the normalised form and is accepted again as it is.

### Files to change

| File                                                   | Change                                                                                                                                                      |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/features/events/EventFormModal.tsx`               | `<ImageUploadField label='Flyer (optional)' folder='events' .../>` becomes `<DriveLinkField label='Flyer (optional)' kind='image' .../>`. Remove `folder`.  |
| `src/features/announcements/AnnouncementFormModal.tsx` | Same swap: `kind='image'`, remove `folder='announcements'`.                                                                                                 |
| `src/features/finance/FinanceEntryFormModal.tsx`       | Same swap: `kind='receipt'`, remove `folder='receipts'` and `allowPdf`.                                                                                     |
| `src/types/gallery.ts`                                 | Remove `thumbnailUrl` from **`NewGalleryPhoto`** only (the server works it out). Keep it on `GalleryPhoto` / `StaffGalleryPhoto`: responses still carry it. |
| `src/services/apiGallery.ts`                           | Update the two comments ("the photo files are uploaded first", "also removes the photo files"). Deleting a photo no longer deletes the file from Drive.     |
| `src/features/gallery/useAddGalleryPhotos.ts`          | Rewrite as below.                                                                                                                                           |
| `src/features/gallery/AddPhotosModal.tsx`              | Replace the file picker with a link box, as below.                                                                                                          |

The saved fields keep their names (`imageUrl`, `receiptUrl`) and stay `string | null`. Only what
goes in them changes: a link instead of an upload address.

**Gallery: `AddPhotosModal` and `useAddGalleryPhotos`.** Keep the album, caption and
"show on the website" fields, and keep adding many photos at once, but the input becomes a
**textarea: one Drive link per line** (label "Photo links, one per line"; keep the 30-line limit and
its message). The hook takes `{ links: string[], caption, album, isPublished }` and, for each
non-blank line in order, calls

```ts
addGalleryPhoto({ imageUrl: link, caption, album, isPublished }); // no thumbnailUrl
```

- Keep the "3 of 8" `progress`. Do not stop at the first failure: carry on with the other lines and
  at the end show which lines failed, each with the server's `message` (for example
  `Line 4: That is a folder link. ...`). Keep the existing `onSettled` query invalidations, so
  photos that were saved still appear.
- Remove the `uploadFile`, `resizeImage`, `LARGE_PHOTO_SIZE` and `THUMBNAIL_SIZE` imports.
- Grid views already use `thumbnailUrl ?? imageUrl`. Leave them as they are.
- `EditPhotoModal` is unchanged: `PUT /api/gallery/:id` still takes only `caption`, `album`,
  `isPublished`. To use a different file, delete the photo and add it again.

### Checklist before calling it done

- [ ] `grep -rn "apiUploads\|uploadFile\|useUploadFile\|resizeImage\|ImageUploadField\|api/files"` over `src/` finds nothing.
- [ ] Event, announcement and finance forms: paste a Drive link, see the preview, save, reopen the record and see the same preview.
- [ ] Pasting a folder link, a non-Drive link or random text shows the messages from section 7 and blocks saving.
- [ ] Clearing the field and saving stores no file (`null`).
- [ ] Gallery: pasting several links adds that many photos, a bad line is reported but the others still save, and they show on the public gallery when published.
- [ ] A file that is **not** shared as "Anyone with the link" shows the "did not load" hint in the preview.
- [ ] `npm run build` (or the repo's usual check) passes with the deleted files gone.

## 0.1 Frontend task: passwords typed by the admin (do this second)

The API no longer emails a set-password link. The Pastor or System Admin types a new person's
first password, and the person must replace it at their first sign-in. Until the frontend does the
work below, **creating an account fails with `400`** (the body now requires `password`) and a
person created this way is stuck behind `403` on every screen.

### What changed in the API

- `POST /api/users` body is now `{ fullName, email, role, password }`.
- `PUT /api/users/:id/password` with `{ password }` → `204`: the admin resets a forgotten
  password. It signs that person out everywhere. Not allowed on yourself (`403`).
- `POST /api/auth/change-password` with `{ currentPassword, newPassword }` → `204`.
- `AuthUser` (login, refresh, `GET /api/auth/me`) has a new `mustChangePassword: boolean`.
- While `mustChangePassword` is `true`, every call except `change-password`, `me`, `logout`
  and `refresh` answers `403` `{ code: "forbidden", message: "Choose a new password before you continue." }`.

### Files to change

1. **`src/types/auth.ts`**: add `mustChangePassword: boolean` to `AuthUser`.
2. **Auth API module**: add `changePassword(currentPassword, newPassword)` →
   `POST /api/auth/change-password`.
3. **Users API module**: `createUser` sends `password`; add `resetUserPassword(id, password)` →
   `PUT /api/users/:id/password`.
4. **Route guard** (the component that waits for `refresh` before showing protected routes): if the
   user is signed in and `mustChangePassword` is `true`, redirect every protected route to
   `/change-password`. Once it is `false`, never show that screen again.
5. **New `/change-password` screen**: fields current password, new password, repeat new password
   (check they match on the client), show/hide buttons. Submit calls `changePassword`. On `204`
   refetch `GET /api/auth/me` (or set `mustChangePassword: false` locally) and go to the
   dashboard; the current session stays signed in, so no new sign-in is needed. Show the API's
   `message` for `400`s ("The current password is not correct.", "Choose a password of at least
   N characters.", "Choose a new password that is different from the current one."). Offer
   "Sign out" because someone may want to leave.
6. **Users screen, "New account" form**: add a password field with a show/hide button and a
   "Make one for me" button (generate a random 12+ character password in the browser with
   `crypto.getRandomValues`). Remove the "will get an email" text. After `201`, show the password
   **once** with a copy button and the note "Give this to them privately. They will choose their
   own at first sign-in."
7. **Users screen, each row**: add "Reset password" (hidden on your own row, and for roles without
   `users.manage`). It opens the same password field, calls `resetUserPassword`, then shows the
   password once the same way.
8. **Sign-in screen**: nothing new; `login` already returns `mustChangePassword`, so the guard in
   step 4 handles the redirect.
9. Keep `/set-password`; the backend route still exists.

### Rules

- Never log, store or put the password in a URL, query string or local storage. Hold it in state
  only while the form or the "show once" panel is open.
- Do not retry a password request automatically.
- A `403` with the message above on any other call means the guard missed a redirect: send the
  person to `/change-password` rather than showing an error toast.

### Checklist

- [ ] Create an account with a password: `201`, the password is shown once, that person can sign in with it.
- [ ] Their first sign-in lands on `/change-password`; no other page is reachable until it is changed.
- [ ] After changing it they reach the dashboard and `mustChangePassword` is `false` after a page reload.
- [ ] A short password, a wrong current password and "same as current" each show the API message.
- [ ] "Reset password" works for another user and is not offered on your own row.
- [ ] The reset person is signed out at once and lands on `/change-password` after signing in again.

## 0.2 Frontend task: import a whole Drive folder into the gallery (do this third)

The Media Head can paste ONE Drive **folder** link and every picture in it becomes a gallery photo.
The API does the listing (Google blocks browsers from doing it). Full request and response shapes:
[Gallery endpoints](#import-a-whole-drive-folder-post-apigalleryimport-folder).

### Files to change

1. **`src/types/gallery.ts`**: add `FolderImportInput = { folderUrl, album, caption, isPublished, confirm }`
   (same `album` / `caption` / `isPublished` types as `NewGalleryPhoto`) and
   `FolderImportResult = { found, newCount, alreadyAddedCount, truncated, sampleNames, createdCount }`.
2. **`src/services/apiGallery.ts`**: add `importGalleryFolder(input)` →
   `POST /api/gallery/import-folder`, returning `FolderImportResult`.
3. **New `src/features/gallery/useImportGalleryFolder.ts`**: two mutations (or one with `confirm`):
   `checkFolder` (`confirm: false`) and `importFolder` (`confirm: true`). After a successful
   import, invalidate the gallery and album queries.
4. **`src/features/gallery/AddPhotosModal.tsx`**: two tabs, **Whole folder** (new) and **Single
   links** (the current one, unchanged). Whole folder shows:
   - a folder link box, the album, the caption and "Show on the website";
   - a **Check folder** button. On success show "42 new photos found, 3 already added, for example
     IMG_001.jpg, IMG_002.jpg" from `newCount`, `alreadyAddedCount` and `sampleNames`;
   - an **Import 42 photos** button, enabled only after a successful check and only if
     `newCount > 0`. It sends the same values with `confirm: true`, then closes the modal and
     shows "42 photos added";
   - if `truncated` is `true`, add "The folder has more than 200 photos. Only the first 200 were
     handled: import again to add the rest.";
   - a note that only pictures directly inside the folder are imported, not sub-folders.
5. Changing the folder link, album, caption or visibility after a check must clear the check, so
   the Import button always matches what was checked.

### Help text (show beside the folder box)

1. Put the pictures in one folder in the church's Google Drive.
2. Right-click the **folder**, choose **Share**, set General access to **Anyone with the link**.
3. Copy the folder link and paste it here.

### Errors to show (always the API's `message`)

`400` not a folder link, a file link, or an empty folder · `404` folder not shared (the message
says how) · `503` Google did not answer (tell them to try again, or use Single links meanwhile) · `429` too
many imports (10 per hour). Do not retry automatically.

### Checklist

- [ ] Check folder shows the counts and sample names and adds nothing to the gallery.
- [ ] Import adds exactly `newCount` photos into the chosen album, in the chosen visibility.
- [ ] Importing the same folder again reports 0 new, N already added, and adds nothing.
- [ ] A file link, plain text and a non-Drive link each show the API message.
- [ ] An unshared folder shows the "Anyone with the link" message.
- [ ] Editing any field after a check disables Import until the folder is checked again.
- [ ] Single links tab still works as before.

## 0.3 Frontend task: testimonies (do this fourth)

Visitors can send a testimony from the website. It stays private until the **Secretary** publishes
it from the dashboard. Only published testimonies appear on the public site. Shapes and routes:
[Testimonies endpoints](#testimonies-testimoniesmanage-secretary) and
[public endpoints](#4-public-website-endpoints-no-sign-in).

### Files to add or change

1. **`src/types/testimonies.ts`** (new): `PublicTestimony`, `TestimonyInput`, `StaffTestimony`
   (see the guide sections above).
2. **`src/utils/permissions.ts`**: add `testimonies.manage` for the Secretary only (the API's matrix
   wins if they differ).
3. **`src/services/apiPublic.ts`** (or the public API module): `getPublicTestimonies(limit)` and
   `submitTestimony(input)`.
4. **`src/services/apiTestimonies.ts`** (new, staff): `listTestimonies({ status, page, size })`,
   `publishTestimony(id)`, `hideTestimony(id)`.
5. **Public website:**
   - a **Share your testimony** form (name, contact, message, "keep me anonymous" checkbox). When
     anonymous is ticked, hide or disable name and contact. Message: 10 to 3000 characters, show a
     counter. After `201` show "Thank you. Your testimony will appear once it has been reviewed.";
     do not add it to the page.
   - a **Testimonies** section (Home or its own page) listing `GET /api/public/testimonies`. Show
     "Anonymous" when `name` is `null`. Render `message` as plain text, never as HTML.
   - a `429` means too many forms from this connection: show the API message.
6. **Dashboard (Secretary):** a **Testimonies** page with tabs Pending, Published, Hidden. Show the
   `pendingCount` as a badge on the menu item. Each row shows name (or "Anonymous"), contact,
   message and date. Pending rows have **Publish** and **Reject** (`hide`). Published rows have
   **Take down** (`hide`). Hidden rows have **Publish**. Refresh the list and the badge after each
   action.

### Checklist

- [ ] Submitting the public form shows the thank-you message and nothing appears publicly yet.
- [ ] An anonymous submission shows no name or contact in the dashboard.
- [ ] The Secretary sees it under Pending with the badge count, publishes it, and it appears on the public site.
- [ ] Taking it down removes it from the public site; publishing again brings it back.
- [ ] Other roles (Treasurer, Media Head, System Admin) do not see the Testimonies menu and get `403` from the API.
- [ ] The public list never shows the contact.

## 0.4 Frontend task: forgot password (do this fifth)

There is still no email provider, so "Forgot password" cannot send a link. It **asks an admin** to
reset the password: the Pastor or System Admin sees the request on the Users screen and types a
new password (`PUT /api/users/:id/password`, section 0.1), which the person must change at their
next sign-in. Signed-in staff can also change their own password at any time.

### Files to change

1. **Sign-in screen:** a **Forgot password?** link to a new `/forgot-password` screen.
2. **New `/forgot-password` screen:** one email field and a button. Call
   `POST /api/auth/forgot-password` with `{ email }`. On `204` always show the same message,
   whatever the email: "If that email belongs to a staff account, the church admin has been asked
   to reset your password. Contact them to get your new password." Never say whether the account
   exists. On `429` show the API message.
3. **Users screen (`StaffUser.passwordResetRequestedAt`):** show a **Reset requested** badge (with
   the date) on rows where it is not `null`, and put those rows first or add a filter. The existing
   **Reset password** action clears it. Consider a badge on the Users menu with the count.
4. **Signed-in staff:** add **Change password** to the account menu (the existing
   `/change-password` screen from section 0.1, with current password required). It is not only for
   the forced first sign-in.

### Checklist

- [ ] Forgot password on a real and on an unknown email show the identical message.
- [ ] After a request, the admin sees "Reset requested" on that person's row.
- [ ] The admin resets the password, the badge disappears, and the person must choose a new password at sign-in.
- [ ] Signed-in staff can change their own password from the account menu.

## 0.5 Frontend task: QR code attendance check-in (do this sixth)

One QR code is printed once and put up in the church. It always points to
`<frontend>/check-in`. The Secretary **opens** check-in for a service; while it is open, anyone
who scans the code enters name, phone and "first time here?". Routes and shapes:
[QR check-in endpoints](#qr-check-in-attendanceview--attendancemanage).

### Files to add or change

1. **`src/types/checkIn.ts`** (new): the types in the endpoints section.
2. **`src/services/apiCheckIn.ts`** (new): `getCheckInStatus()`, `checkIn(input)` (public);
   `getCheckInQr` (a blob), `listCheckInSessions`, `openCheckIn`, `closeCheckIn(id)`, `listCheckIns(id)` (staff).
3. **New public route `/check-in`** (no sign-in, phone-sized first). It must work on a direct
   visit: the `vercel.json` rewrite to `index.html` already covers that.
   - On load call `GET /api/public/check-in`. If `open` is `false`: "Check-in is not open right
     now. Please ask an usher."
   - If open: show the service name and date, **Full name**, **Phone number**
     (`inputmode="tel"`) and a **This is my first time** checkbox. Large submit button.
   - On `201`: "Thank you, you are checked in." Checking in twice shows the same message.
     Offer "Check in another person" (families share a phone, but each needs their own number).
   - A short line under the form: "Your name and number are seen only by the church secretary and
     pastor."
   - Show the API `message` on `400` (bad phone), `409` (closed) and `429`.
4. **Dashboard, Attendance page: a "QR check-in" panel**
   - **Open check-in** (service name; optional length, default 4 hours). **Close** while open.
     `409` on open means another service is still open: show the message.
   - While open, show the live total and first-time count (refetch every 15 seconds) and the list
     of names with phones.
   - **Record attendance** button: opens the existing attendance form with service name, date,
     total and first-time visitors filled in from the session. The Secretary adjusts the total
     for people who did not scan (children, no phone) and saves as usual.
5. **QR code for printing:** add a **Print QR code** button. Fetch `GET /api/check-in-qr` with the
   Bearer token (it returns an SVG; an `<img src>` alone cannot send the token), turn the blob into
   an object URL and show it large under the heading "Scan to mark your attendance" in a
   print-friendly view. No QR library is needed in the frontend. Pastor and Secretary only.

The printed code stays valid as long as the website address does. **If the domain changes, print
a new one.**

### Checklist

- [ ] Scanning the printed code on a phone opens `/check-in`.
- [ ] Closed: the "not open" message. Open: the form with the service name.
- [ ] A check-in appears in the dashboard within 15 seconds; the same number twice counts once.
- [ ] A wrong phone number shows the API message.
- [ ] **Record attendance** pre-fills the existing form.
- [ ] Treasurer, Media Head and others never see names or phones.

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

### 1.3 New staff get a password typed by the admin

There is no email provider, so there is no emailed link. The Pastor or System Admin types the
person's first password when creating the account (`POST /api/users`) and passes it on privately.
The account is marked `mustChangePassword: true`: until the person has replaced it with
`POST /api/auth/change-password`, every route except `change-password`, `me`, `logout` and
`refresh` answers `403` with the message "Choose a new password before you continue." Redirect to
a change-password screen whenever `mustChangePassword` is `true`. Forgotten passwords: the admin
resets them with `PUT /api/users/:id/password`, which has the same effect. `/auth/set-password`
still exists for the first admin made by `npm run db:seed` without a password.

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
6. If `user.mustChangePassword` is `true` (a new account, or an admin reset), only `change-password`,
   `me`, `logout` and `refresh` work. Send the person to the change-password screen
   ([section 0.1](#01-frontend-task-passwords-typed-by-the-admin-do-this-second)).

```ts
type AuthUser = {
  id: string;
  fullName: string;
  email: string;
  role: 'PASTOR' | 'SECRETARY' | 'TREASURER' | 'MEDIA_HEAD' | 'DEPARTMENT_LEADER' | 'SYSTEM_ADMIN';
  extraPermissions: Permission[];
  mustChangePassword: boolean; // true: send them to the change-password screen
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

| Route                            | Body                               | Success                     | Notes                                                                                                                                                                                                                                                 |
| -------------------------------- | ---------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/auth/login`           | `{ email, password }`              | `200 { accessToken, user }` | 10 attempts / 15 min per IP. Email is case-insensitive.                                                                                                                                                                                               |
| `POST /api/auth/refresh`         | none (cookie)                      | `200 { accessToken, user }` | `401` clears the cookie: go to the sign-in page. 120 / 15 min.                                                                                                                                                                                        |
| `POST /api/auth/logout`          | none                               | `204`                       | Bearer required.                                                                                                                                                                                                                                      |
| `GET /api/auth/me`               | none                               | `200 AuthUser`              | Bearer required.                                                                                                                                                                                                                                      |
| `POST /api/auth/forgot-password` | `{ email }`                        | `204`                       | Public. Always `204`, whether or not the email has an account (never say which). It only flags the account; **no email is sent**. A Pastor or System Admin then sees "Reset requested" on the Users screen and types a new password. 5 / hour per IP. |
| `POST /api/auth/change-password` | `{ currentPassword, newPassword }` | `204`                       | Bearer required; works while `mustChangePassword` is `true`. Wrong current password, a too-short new one, or the same one again → `400` with a message to show. Signs out the other sessions, keeps this one. 10 / 15 min.                            |
| `POST /api/auth/set-password`    | `{ token, password }`              | `204`                       | `token` comes from the emailed link `…/set-password?token=…`. Password ≥ the minimum length (the error message says it). One use only; signs out the person's other sessions. 10 / 15 min. Then send them to sign in.                                 |

## 4. Public website endpoints (no sign-in)

No token. They return **published content only**; no parameter can widen that. All `limit`
parameters are 1–50, default 20.

| Route                              | Query                                     | Response                 |
| ---------------------------------- | ----------------------------------------- | ------------------------ |
| `GET /api/public/events`           | `when=upcoming\|past` (required), `limit` | `PublicEvent[]`          |
| `GET /api/public/announcements`    | `limit`                                   | `PublicAnnouncement[]`   |
| `GET /api/public/sermons`          | `limit`                                   | `PublicSermon[]`         |
| `GET /api/public/gallery`          | `limit`                                   | `PublicPhoto[]`          |
| `GET /api/public/testimonies`      | `limit`                                   | `PublicTestimony[]`      |
| `POST /api/public/testimonies`     | body below                                | `201 { received: true }` |
| `POST /api/public/prayer-requests` | body below                                | `201 { received: true }` |
| `POST /api/public/contact`         | body below                                | `201 { received: true }` |

```ts
type PublicTestimony = {
  id: string;
  name: string | null;
  message: string;
  publishedAt: string | null;
};

// POST /api/public/testimonies. Saved as pending: it is NOT shown until the Secretary publishes it.
type TestimonyInput = {
  name: string | null; // max 120
  contact: string | null; // phone or email, max 120. Staff only, never shown publicly
  message: string; // 10 to 3000 characters
  anonymous: boolean; // true: the API keeps no name or contact
};
```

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
| `testimonies.manage`   |        |     ✓     |           |            |             |              |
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

### QR check-in (`attendance.view` / `attendance.manage`)

| Route                                      | Permission          | Notes                                                                                                                                                                     |
| ------------------------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/public/check-in`                 | none                | `{ open, serviceName, date }` (the last two `null` when closed)                                                                                                           |
| `POST /api/public/check-in`                | none                | `{ name, phone, firstTimeVisitor }` → `201 { received, serviceName }`; `409` when closed. 600 / 15 min per IP                                                             |
| `GET /api/check-in-qr`                     | `attendance.view`   | the printable QR code, `image/svg+xml`                                                                                                                                    |
| `GET /api/check-in-sessions`               | `attendance.view`   | `page`, `size` → `Page<CheckInSession>` **plus `checkInUrl`**                                                                                                             |
| `POST /api/check-in-sessions`              | `attendance.manage` | `{ serviceName, durationMinutes? }` (15–720, default 240), today in Accra → `201` session plus `checkInUrl`. `409` if one is already open. Reopens the same service today |
| `PUT /api/check-in-sessions/:id/close`     | `attendance.manage` | returns the session; safe to repeat                                                                                                                                       |
| `GET /api/check-in-sessions/:id/check-ins` | `attendance.view`   | `page`, `size` → `Page<CheckIn>`, in arrival order                                                                                                                        |

```ts
type CheckInSession = {
  id: string;
  serviceName: string;
  date: string; // YYYY-MM-DD
  isOpen: boolean;
  closesAt: string;
  total: number;
  firstTimeVisitors: number;
};
type CheckIn = {
  id: string;
  name: string;
  phone: string;
  firstTimeVisitor: boolean;
  checkedInAt: string;
};
```

Check-ins never create or change an attendance record; that is still entered by hand. Do not put
names or phone numbers in analytics, error reports or `console.log`.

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

| Route                             | Permission       | Notes                                                              |
| --------------------------------- | ---------------- | ------------------------------------------------------------------ |
| `GET /api/gallery`                | `gallery.manage` | `?album&page&size` → `Page<StaffGalleryPhoto>`                     |
| `GET /api/gallery/albums`         | `gallery.manage` | `string[]` of album names                                          |
| `POST /api/gallery`               | `gallery.manage` | `{ imageUrl, caption, album, isPublished }` → `201`                |
| `PUT /api/gallery/:id`            | `gallery.manage` | `{ caption, album, isPublished }` (the image itself cannot change) |
| `DELETE /api/gallery/:id`         | `gallery.manage` | `204`; the file stays in Drive                                     |
| `POST /api/gallery/import-folder` | `gallery.manage` | whole Drive folder, see below. 10 / hour per IP                    |

`imageUrl` is the photo's Google Drive share link (required). The API saves it as an `<img>` address and
works out `thumbnailUrl` (a 400px version for the grid) itself, so send only one link.
`StaffGalleryPhoto = { id, imageUrl, thumbnailUrl, caption, album, isPublished, uploadedBy, createdAt }`.

#### Import a whole Drive folder: `POST /api/gallery/import-folder`

Body: `{ folderUrl, album, caption, isPublished, confirm }`. `folderUrl` is the Drive **folder** link
(the folder must be shared "Anyone with the link"). Call it with `confirm: false` first to check
the folder, show the numbers, then again with `confirm: true` to import. Both answer `200`:

```ts
type FolderImportResult = {
  found: number; // pictures seen in the folder (at most 200)
  newCount: number; // not yet in the gallery
  alreadyAddedCount: number; // skipped, so importing twice never duplicates
  truncated: boolean; // the folder has more than 200: import again for the rest
  sampleNames: string[]; // up to 5 new file names, for the preview
  createdCount: number; // 0 on a preview, newCount after an import
};
```

Only JPG, PNG, WebP and GIF files directly inside the folder are imported (not sub-folders, not
HEIC). Show the API `message` for errors: `400` (not a folder link, a file link, or an empty
folder), `404` (folder not shared: tells them how), `503` (Google did not answer: try again later or use Single
links). No Google key or setup is needed; the folder only has to be shared. Suggested screen: a "Whole
folder" tab beside "Single links" in the add-photos form, with "Check folder" and "Import N photos"
buttons.

### Testimonies (`testimonies.manage`: Secretary)

| Route                              | Notes                                                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /api/testimonies`             | `?status=pending\|published\|hidden\|all` (default `pending`), `page`, `size` → `Page` **plus `pendingCount`** |
| `PUT /api/testimonies/:id/publish` | makes it public; returns the item; safe to repeat                                                              |
| `PUT /api/testimonies/:id/hide`    | turns a pending one down, or takes a published one off the site; safe to repeat                                |

```ts
type StaffTestimony = {
  id: string;
  name: string | null;
  contact: string | null; // staff only
  message: string;
  isAnonymous: boolean;
  status: 'PENDING' | 'PUBLISHED' | 'HIDDEN';
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null; // full name of who last published or hid it
};
```

Nothing is deleted. A hidden testimony can be published again. Do not put the message text in
analytics, error reports or `console.log`.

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

| Route                         | Notes                                                                                                                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/users`              | `StaffUser[]` by name                                                                                                                                                                                                    |
| `POST /api/users`             | `{ fullName, email, role, password }` → `201 StaffUser`; password ≥ the minimum length; the person must change it at first sign-in (see [1.3](#13-new-staff-get-a-password-typed-by-the-admin)). Duplicate email → `409` |
| `PUT /api/users/:id/password` | `{ password }` → `204`. Admin reset: signs that person out everywhere and makes them choose a new one. Not yourself (`403`)                                                                                              |
| `PATCH /api/users/:id`        | `{ role?, active? }` (at least one). Not yourself (`403`). `active: false` signs them out everywhere at once                                                                                                             |

```ts
type StaffUser = {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  active: boolean;
  lastSignInAt: string | null;
  passwordResetRequestedAt: string | null; // set when the person used "Forgot password"; cleared by a reset
};
```

There is no public registration and no delete; deactivate instead. The admin types a new
person's first password and any reset ([section 0.1](#01-frontend-task-passwords-typed-by-the-admin-do-this-second)).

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
- Rate limits (per IP): sign-in 10 / 15 min · set-password 10 / 15 min · change-password 10 / 15 min · forgot-password 5 / hour · refresh 120 / 15 min ·
  public forms 5 / hour.
- Local development: `npm run dev` serves `http://localhost:8080`; the Vite proxy forwards `/api`.
- Enums are `UPPER_SNAKE_CASE` strings; display labels belong in the frontend.
