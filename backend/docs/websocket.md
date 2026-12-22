# Sekret WebSocket Gateway

Ahmad's Sprint 2 contribution. Authenticated browsers connect over WebSocket; the Node gateway keeps one persistent TCP session per user to the existing C chat server. The C server remains responsible for sequencing and room broadcasts.

## Connection URL

```
ws://127.0.0.1:3000/ws
```

Attached to the existing Express HTTP server on the same port. Do not put JWT tokens in the WebSocket URL.

## Authentication

Send this JSON frame first (within the auth deadline, default 5 seconds):

```json
{
  "type": "auth",
  "token": "<JWT>"
}
```

Success:

```json
{
  "type": "auth_ok",
  "userId": "1",
  "username": "alice"
}
```

The gateway trusts only `verifyToken` from auth.js. Client-supplied usernames are ignored.

After auth the gateway registers with the C server:

```
USER alice
```

and waits for `OK USER` before accepting chat commands.

## Join and leave

Join (membership is checked in PostgreSQL first):

```json
{ "type": "join", "room": "os" }
```

Success:

```json
{ "type": "joined", "room": "os" }
```

Leave the active room:

```json
{ "type": "leave" }
```

Success:

```json
{ "type": "left", "room": "os" }
```

The C server allows one active room per TCP connection.

## Room presence

Clients that want real-time room presence updates backed by `ActiveSessionRegistry` can opt in when joining:

```json
{ "type": "join", "room": "os", "presence": true }
```

or send `{ "type": "presence" }` after joining. Subscribed clients receive:

```json
{
  "type": "presence",
  "room": "os",
  "online": ["alice", "bob"],
  "count": 2
}
```

whenever members join, leave, or disconnect from that room.

## Sending and receiving messages

Send:

```json
{ "type": "message", "text": "Hello everyone" }
```

The gateway forwards `MSG Hello everyone` on the persistent TCP session. When the C server broadcasts:

```
MSG os 1 alice Hello everyone
```

connected clients in that room receive:

```json
{
  "type": "message",
  "room": "os",
  "sequence": "1",
  "username": "alice",
  "text": "Hello everyone"
}
```

Node does not invent a second broadcast path. Only the originating sender's session persists the acknowledged message to PostgreSQL.

## Error responses

```json
{
  "type": "error",
  "error": "not_a_member",
  "message": "User is not a member of room os"
}
```

Common `error` codes:

| Code | Meaning |
|---|---|
| `invalid_json` | Malformed WebSocket payload |
| `unknown_message_type` | Unsupported `type` |
| `unauthenticated` / `auth_timeout` / `invalid_token` | Auth failure |
| `token_in_url_forbidden` | Token passed in the URL |
| `not_a_member` | PostgreSQL membership check failed |
| `invalid_room` / `not_in_room` | Room state error |
| `message_too_long` / `empty_message` / `invalid_message` | Text validation |
| `duplicate_username` | Username already active |
| `tcp_disconnected` / `c_server_unavailable` / `c_server_timeout` | C server problems |
| `database_error` | Persistence failed after delivery |

## How to test with Postman

1. Start PostgreSQL, the C chat server, and `node --env-file=.env server.js` from `backend/`.
2. In Postman create a WebSocket request to `ws://127.0.0.1:3000/ws`.
3. Connect, then send the auth JSON with a valid token from POST /api/auth/login.
4. Send join / message / leave frames as shown above.
5. Open a second WebSocket tab as another member of the same room to observe live broadcasts.

Postman's HTTP collection still covers `POST /api/rooms/:room/messages`. If that user already has an active WebSocket session in the same room, HTTP reuses the persistent TCP connection instead of opening a second `USER` registration.

## Integration instructions

1. Install dependencies: `cd backend && npm ci`
2. Wire-up is already in `server.js` via `attachWebSocketServer({ server, pool, chat, verifyToken, activeSessions })`.
3. Set JWT_SECRET and initialize the database as documented in backend/README.md.
4. Share `ActiveSessionRegistry` with Qasim's HTTP send path (already passed into `createApp`) so concurrent HTTP sends do not fight the C server's single-username rule.
5. Run npm test and the live checks in backend/README.md.

### Module layout

```
backend/websocket/gateway.js      WebSocket server + auth deadline + heartbeat
backend/websocket/connection.js   Persistent TCP session + registry + DB hooks
backend/websocket/protocol.js     Length-prefixed framing + validation helpers
backend/test/websocket.test.js    Simulated protocol tests
backend/docs/websocket.md         This document
```
