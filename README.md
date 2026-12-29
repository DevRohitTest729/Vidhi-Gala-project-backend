# Scheduled Events API

A Node.js/Express API backed by MySQL that authenticates with username and password, accepts events with multiple photos, hides events until their scheduled publish instant, and formats event times in the viewer's timezone.

## Requirements and setup

- Node.js 20 or newer
- MySQL 8 or newer, running locally or reachable over the network
- Copy `.env.example` to `.env`.
- Set a unique `JWT_SECRET` of at least 32 characters and an `ADMIN_PASSWORD` of at least 12 characters.
- Set `MYSQL_USER` and `MYSQL_PASSWORD` to your MySQL credentials. The example uses `root` / `admin` and creates the `events_api` database automatically on startup; this MySQL user needs permission to create databases and tables.
- Run `npm install`, then `npm start`.

The first startup creates the configured API admin user if it does not already exist and grants that account the `admin` role. This is separate from the MySQL login. Changing `ADMIN_PASSWORD` later does not reset an existing user's password. After upgrading, log in again to get a token containing the role. Uploaded photos are stored locally in `uploads/`.

## Endpoints

### Login

`POST /api/auth/login`

```json
{ "username": "admin", "password": "your-password" }
```

Returns a one-hour JWT bearer token. Use it as `Authorization: Bearer <token>` for event creation and deletion.

### Create an event

`POST /api/events` (authenticated, `multipart/form-data`)

Fields:

- `title` (required, up to 160 characters)
- `description` (required, up to 5000 characters)
- `category` (required, up to 80 characters)
- `categoryId` (optional; use an ID returned from the admin categories API)
- `publishAt` (required ISO 8601 date-time with `Z` or an explicit UTC offset)
- `photos` (one or more JPEG, PNG, or WebP image files; up to 10, 5 MB each)

Example `publishAt`: `2027-01-15T18:30:00+05:30`. Upload the `photos` field once per photo.

### List published events

`GET /api/events?timezone=Asia/Kolkata`

The `timezone` parameter is an IANA timezone and defaults to `UTC`. Only events whose `publishAt` instant is at or before the current instant are listed. Response items include `publishAt` in UTC, `publishAtLocal` formatted for the requested timezone, the timezone name, and photo URLs. Invalid timezone names return `400`.

### Delete an event

`DELETE /api/events/:id` (authenticated)

Only the user who created the event can delete it. Returns `204` on success.

## Admin endpoints

Use the bearer token for the configured admin account. Other accounts receive `403`.

### List events with owner and media details

`GET /api/admin/events?status=published&timezone=Asia/Kolkata`

- `status` may be `published` (publish time has passed) or `waiting` / `not-published` (publish time is still in the future); omit it to see both.
- `timezone` accepts an IANA timezone and defaults to `UTC`. Each item includes UTC `publishAt`, localized `publishAtLocal`, `publishStatus`, the creating user's ID and username, category, photos under `media.photos`, and deletion state.
- Temporarily deleted events are hidden by default. Use `includeDeleted=true` to include them.

### Temporarily or permanently delete an event

`DELETE /api/admin/events/:id` with JSON body:

```json
{ "mode": "temporary" }
```

Temporary deletion hides the event from public lists while keeping it and its media for restoration. Restore it with `POST /api/admin/events/:id/restore`.

Permanent deletion removes the event and its uploaded photos. It requires an explicit confirmation value:

```json
{ "mode": "permanent", "confirmation": "PERMANENTLY_DELETE" }
```

### Manage nested categories

- `GET /api/admin/categories` returns the categories as a nested tree.
- `POST /api/admin/categories` creates a category, with `parentId: null` for a root category or an existing category ID to nest it.

Example:

```json
{ "name": "Music", "parentId": 1 }
```

Names are trimmed and limited to 80 characters; a parent must exist, and sibling names must be unique.

## Timezone note

An event's publish date-time must include a timezone offset; the API converts it to a UTC instant for storage and comparison. Listing uses the same absolute instant for every user, so changing a viewer's timezone changes only the displayed local time—not when the event becomes visible. Clients should send their IANA timezone (for example, `Asia/Kolkata` or `America/New_York`) when listing events.

## Test

Run `npm test`.
