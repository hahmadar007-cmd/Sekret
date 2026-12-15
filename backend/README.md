# Sekret • Sprint 2 message API

Qasim's backend contribution handles HTTP, the framed TCP conversation and the PostgreSQL write. The server listens on loopback. Use synthetic messages only during development. The demo stores plain text and has no end-user login.

## Run the tests

Use Node 22 or 24. From the repository root run:

```sh
cd backend
npm ci
npm test
```

The default suite uses local TCP peers and a database substitute. For the live test, start a dedicated chat build on port 5555 and use a disposable PostgreSQL database where the test role can create temporary tables. The test sends a real message as alice in os and checks the saved row. It does not need the team's migrations.

```sh
TEST_DATABASE_URL=postgresql://localhost/sekret_test TEST_C_PORT=5555 npm test
```

The Sprint 1 listener-only build closes connections. To run the full demo, merge the room and worker implementations, rebuild with make, run make check and start ./sekret_server from the repository root.

## Run the API

After the team applies the schema and seeds alice as a member of os, copy .env.example to .env in backend. Set DATABASE_URL for your database. Generate a local DEMO_TOKEN with the following command and put the value in .env. Keep it private.

```sh
node -p "require('node:crypto').randomBytes(32).toString('hex')"
node --env-file=.env server.js
```

Import Sekret.postman_collection.json into Postman and set the local token variable. GET /health checks HTTP liveness only. POST /api/rooms/os/messages accepts a JSON text field of 1–512 UTF-8 bytes, with no NUL, CR or LF. Room names use 1–32 ASCII letters, digits, underscores or hyphens. The sender comes from middleware. Without a configured token the send route returns 401.

The API checks membership, sends USER, JOIN and MSG, waits for the matching broadcast and inserts one row. HTTP 201 includes id, created_at, room, username, text and sequence. Sequence is a decimal string because C uses uint64. It resets on daemon restart. Use the database id as the persistent identifier.

| Status | Meaning |
|---|---|
| 400 / 413 | Invalid input or oversized request |
| 401 / 403 | Missing or invalid credentials / no membership |
| 409 | Username already active in C |
| 502 | Unexpected daemon frame |
| 503 | Database or daemon unavailable, busy or disconnected |
| 504 | Daemon deadline exceeded |

Delivery and persistence are separate. If delivery succeeds but the insert fails, the API returns delivered_storage_unconfirmed. Check history before retrying that error or a timeout, since a retry can duplicate a message.

## Proposed integration tasks for separate commits

- Ahmad — WebSocket bridge and disconnect handling. Reuse the authenticated connection for live sends. The daemon rejects a second connection with the same username.
- Hadi — PostgreSQL schema, keys, indexes, seed data and member-only history. Match users(id, username), rooms(id, name), members(user_id, room_id) and messages(id, room_id, user_id, body, sequence numeric(20,0), created_at default now()). Generate message IDs in PostgreSQL.
- Muzammil — registration, password hashing, login and session checks. Coordinate the password hash column with Hadi. Replace the demo middleware with a verified req.username and reject invalid sessions.

Before tagging v0.2, rerun the live test with the team's C modules and verify a logged-in user can send and reload a saved message after restarting the API.

OpenAI Codex assisted with backend implementation, tests and documentation.
