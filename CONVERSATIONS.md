# Sprint 3 · Conversations

This work covers the rooms and history assignment on top of `feat/live-chat` at `ae59365`. It uses Qasim's authenticated shell, Ahmad's WebSocket gateway and the existing C worker queues. Codex assisted with implementation, verification and documentation for mQ-beep. The module assignment belongs to Hadi. Review before integration.

## Try it with two accounts

1. Run `docker compose up --build`. Open http://localhost:8080 in two separate browser profiles. Register different usernames and sign in. For a physical phone use the HTTPS configuration in [FOUNDATION.md](FOUNDATION.md).
2. In one profile choose **+ Group** and enter a unique name such as OS-Lab. In the other, wait up to ten seconds for the public list to refresh, then join. Send a message each way. **Chats** closes the live connection and retains membership. **Leave group** removes membership.
3. Search for the other username and start a private chat. Both users see the same conversation. The inbox shows activity and an unread counter without quoting private text. A public group is open to anyone with a signed-in account, including its earlier history.
4. Use **+** beside the message field. Choose a lifetime for the next send, or attach a PNG, JPEG or PDF up to 5 MiB. A file is sent on its own. Any draft stays for the next message. Tap the file in the other profile to download. Check a 30-second message in both profiles after expiry and after reopening.

## Interfaces and rationale

- `frontend/RoomList.jsx` accepts `api`, `offline` and `onSelect`. It returns a room with `id`, `name`, `displayName` and `type`. The C join uses the internal name. The UI uses the other username for private rooms. Only username search is exposed.
- `backend/conversations.js` registers the authenticated routes below. Creation locks the rooms table for the count and insert. The unique sorted pair prevents two private rooms when both people start the same chat. Public join and leave exclude private rooms.
- PostgreSQL message IDs drive the cursor and monotonically increasing read position. The daemon can reuse a sequence after restart. A live echo has no database ID yet, so `chatProtocol.js` reconciles it against a new stored row using room, sequence, sender and message content. History loads 50 rows at a time. The open view marks a visible conversation read near the bottom.
- `frontend/SharedItems.jsx` integrates timers and downloads into LiveChat. The server stages the payload in PostgreSQL and sends an opaque reference through the same C delivery path. The existing sender saves the C echo once. A trigger binds the staged record by reference, room and sender inside that insert. A deferred foreign key allows the trigger to refer to the new ID. The client reloads metadata from authenticated history. No file bytes go to the C daemon.
- The API excludes expired data from history, inbox counters, previews and file downloads immediately. The server sweeps on startup and every minute. Deleting a message cascades to its file. Staged items still unlinked after 15 minutes are removed. The service worker excludes authenticated requests and API routes.

| Method and path under /api | Input or result |
| --- | --- |
| GET /rooms | Joined rooms, last activity, unread counts and available public groups |
| GET /users/search?q=prefix | Up to 20 usernames |
| POST /conversations/private | Send username. Returns the existing or newly created room |
| POST /rooms | Send name. Use 1–32 letters, numbers, hyphens or underscores. The dm_ prefix is reserved |
| POST /rooms/:room/join or /leave | Public groups only |
| GET /rooms/:room/messages | Optional limit and before cursor. Rows include expires_at, filename, bytes and caption where applicable |
| POST /rooms/:room/read | Send through as a decimal message ID string in this room |
| POST /rooms/:room/items | JSON text and ttl in seconds, or application/octet-stream with X-Filename and optional X-Lifetime |
| GET /rooms/:room/files/:id | Authenticated download by message ID while a member and before expiry |

## Operational limits

- The daemon has ten named room slots, including three seeded public rooms. The API caps creation at ten total. Leaving a room does not free its slot. Coordinate a capacity change with the C team before expanding the deployment.
- File data lives in the existing PostgreSQL volume. Uploads check filename, extension, size and signature. This is a lab limit, with no malware scanning or large-file streaming. Timers support 30 seconds, 5 minutes, 1 hour and 1 day. The default keeps the message. Downloaded copies and backups can persist.
- Private means membership restricted. The server can read the data. Encryption remains with Muzammil. The sharing UI disables sending through this path if an encryption hook is supplied. No phone-auth changes are included.
- The schema is additive and reapplied by the existing API startup command. Keep the database volume. No separate upload directory or new secret is required.

## Validation

Local Linux checks used an isolated PostgreSQL instance, the C daemon, Express, the Vite production preview and Chromium. The strict C smoke suite, 26 backend tests with live database and C checks enabled, 10 frontend tests and production build passed. Schema initialization ran twice. Live checks covered delivery, cursor paging, daemon outage and persistence across process and database restarts.

The existing CI entry point `node backend/live.js` also runs `backend/verify-conversations.js` on a **fresh disposable stack**. It creates test accounts, races both direct-chat requests, checks a third account cannot access them, verifies read counts and group exit, rejects invalid and oversized files, compares downloaded bytes, advances expiry on its own test rows and checks cascade deletion. Do not run this fixture on a shared database.

Two Chromium profiles exercised sign-in, group creation and joining, messages in both directions, file upload and byte-for-byte download, a real 30-second expiry, history reopening, leaving, username search, private chat and offline controls. Checked horizontal bounds and composer visibility at 320×568, 375×667, 390×844, 412×915, 430×932, 768×1024, 1366×768 and 667×326. Physical iOS and Android acceptance and real keyboard handling remain open. Docker was unavailable in the local runner. See the pull request for Compose CI status.
