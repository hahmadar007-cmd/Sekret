# Message History API

Coexists with `POST /api/rooms/:room/messages` and uses the shared PostgreSQL pool and authentication middleware injected into `createApp`.

## Endpoint

```http
GET /api/rooms/:room/messages
```

Requires the existing authentication middleware to populate a valid `req.username` and checks room membership in PostgreSQL before returning any rows.

## Query Parameters

| Parameter | Type | Default | Constraints |
|---|---|---|---|
| `limit` | positive integer | `50` | `1` to `100` |
| `before` | positive integer (`BIGINT` string) | none | `1` to `9223372036854775807` (exclusive cursor on `messages.id`) |

Examples:

- `GET /api/rooms/os/messages`
- `GET /api/rooms/os/messages?limit=20`
- `GET /api/rooms/os/messages?limit=20&before=150`

Messages are fetched newest-first from PostgreSQL using `idx_messages_room_id_id_desc` (`ORDER BY msg.id DESC LIMIT $n`), then reversed into chronological order for display.

## Response (`200 OK`)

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

- `text` maps to the `messages.body` column in PostgreSQL.
- `id` and `sequence` are returned as decimal strings to avoid JavaScript precision loss for `BIGINT` and `NUMERIC(20,0)`.
- `nextCursor` is the oldest `id` in the returned page when older messages exist, otherwise `null`. Pass `before=<nextCursor>` to load the previous page.
- A valid room with no messages returns `200 OK` with `"messages": []` and `"nextCursor": null`.
- `password_hash` and other private account fields are never selected or returned.

## Error Responses

| Status | Body | Meaning |
|---|---|---|
| `400` | `{ "error": "invalid_room" }` | Room name fails `/^[A-Za-z0-9_-]{1,32}$/` |
| `400` | `{ "error": "invalid_pagination" }` | `limit` or `before` is invalid or out of range |
| `401` | `{ "error": "unauthorized" }` | Missing, invalid, or rejected authentication |
| `403` | `{ "error": "not_a_member" }` | Authenticated user is not a member of the requested room |
| `503` | `{ "error": "database_unavailable" }` | PostgreSQL query failed (no raw SQL or credentials exposed) |

## Router Integration

`backend/routes/history.js` exports `createHistoryRouter({ pool, authenticate })` and is mounted in `backend/app.js`:

```js
const { createHistoryRouter } = require('./routes/history');
app.use(createHistoryRouter({ pool, authenticate }));
```
