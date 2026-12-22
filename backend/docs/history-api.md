# SEKRET — Message History API

Retrieves previously persisted chat messages for an authenticated member of a room using cursor pagination.

## Endpoint

`GET /api/rooms/:room/messages`

Coexists with `POST /api/rooms/:room/messages` in [app.js](../app.js).

## Authentication & Authorization

- Requires the existing `authenticate` middleware (which sets `req.username`).
- Verifies that `req.username` belongs to `:room` via the `members` table before returning any messages.

## Query Parameters

| Parameter | Type | Default | Constraints |
|---|---|---|---|
| `limit` | Positive integer | `50` | `1` to `100` |
| `before` | Positive integer string (message `id`) | omitted | Signed 64-bit `BIGINT` (`1` to `9223372036854775807`) |

PostgreSQL fetches the newest matching rows (`ORDER BY m.id DESC LIMIT limit + 1`), then the API reverses the selected page so messages are returned in chronological order (`oldest -> newest`).

## Example Requests

```http
GET /api/rooms/os/messages
Authorization: Bearer <token>
```

```http
GET /api/rooms/os/messages?limit=20&before=150
Authorization: Bearer <token>
```

## Success Response (`200 OK`)

```json
{
  "room": "os",
  "messages": [
    {
      "id": "1",
      "room": "os",
      "username": "alice",
      "text": "Hello everyone",
      "sequence": "1",
      "created_at": "2026-12-15T12:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

- `id` and `sequence` are returned as strings so PostgreSQL `BIGINT` and `NUMERIC(20, 0)` values never lose precision in JavaScript.
- `text` maps to the `messages.body` column.
- When older messages exist before the returned page, `nextCursor` equals `messages[0].id`. Pass `?before=<nextCursor>` to load the previous page.
- A valid room with no messages returns HTTP `200` with `"messages": []` and `"nextCursor": null`.

## Error Responses

| Status | Error Code | Reason |
|---|---|---|
| `400` | `invalid_room` / `invalid_pagination` | Invalid room name, `limit`, or `before` cursor |
| `401` | `unauthorized` | Missing or invalid authentication |
| `403` | `not_a_member` | Authenticated user is not a member of `:room` |
| `503` | `database_unavailable` | PostgreSQL pool is unavailable or query failed |

Raw SQL errors, connection strings, and credentials are never included in API responses.
