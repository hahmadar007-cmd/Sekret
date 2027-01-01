# Sekret backend

Use Node 22 or 24, PostgreSQL and the C daemon on Linux or WSL. Keep the services on loopback. Group text is readable by the server. Direct chat uses client-side encryption as described in [VIVA.md](../VIVA.md). Use test data only.

## Setup

From the repository root, run make check and start ./sekret_server. In another shell, create a dedicated database owned by your local PostgreSQL role, then run:

    cd backend
    npm ci
    cp .env.example .env

Set DATABASE_URL in .env. For Ubuntu peer authentication, use postgresql://localhost/sekret?host=/var/run/postgresql with a database named sekret. Generate JWT_SECRET once with openssl rand -hex 32. Keep .env private.

    node --env-file=.env db/init.js
    node --env-file=.env server.js

Initialization creates users, rooms, members and messages and seeds general, programming and os. Repeating it preserves data. The server listens on 127.0.0.1:3000. GET /health checks HTTP liveness only.

## Requests

Import Sekret.postman_collection.json. Set username and password locally. POST /api/auth/register and /api/auth/login take username and password as JSON. Use 1–32 letters, digits, underscores or hyphens for usernames, and at least 8 characters up to 72 UTF-8 bytes for passwords. Registration joins general. User-initiated joins and direct chat creation are documented in [Conversations](../CONVERSATIONS.md). Registration and login allow 5 and 10 attempts per IP per 15 minutes respectively.

Copy the login response token into the local token variable. The Bearer token lasts one hour. GET /api/auth/me returns the account. See [WebSocket frames](docs/websocket.md) for the same token over /ws.

POST /api/rooms/general/messages accepts a JSON text field of 1–512 UTF-8 bytes. The daemon broadcasts before storage. HTTP 201 returns the stored id and the per-room sequence. GET /api/rooms/general/messages?limit=20 returns the latest page in reading order. Pass nextCursor as before for older messages. Limit is 1–100. Use database IDs across restarts since the daemon resets sequences.

Missing credentials return 401 and missing membership returns 403. An unavailable daemon returns 503 and a timeout returns 504. Check history before retrying a timeout or delivered_storage_unconfirmed to avoid duplicate sends.

## Verification

Run npm test. To include the real SQL and TCP test, set TEST_DATABASE_URL and TEST_C_PORT to a dedicated test database and running C port. For the full live check start the API against a fresh initialized test database. In a separate backend shell run:

    export TEST_PASSWORD=$(openssl rand -hex 16)
    node --env-file=.env live.js
    # Stop only the C daemon.
    node --env-file=.env live.js offline
    # Restart PostgreSQL, C and Node with the same settings and database.
    node --env-file=.env live.js restart

The first command creates alice and bob and sends two messages. The other checks verify the failed send and compare paginated history against SQL. Use the same shell for all three checks.
