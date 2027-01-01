# Sprint 3 · Conversations

This work covers the rooms and history assignment on top of `feat/live-chat` at `ae59365`. It uses Qasim's authenticated shell, Ahmad's WebSocket gateway and the existing C worker queues. Codex assisted with implementation, verification and documentation for mQ-beep. The module assignment belongs to Hadi. Review before integration.

## Try it with two accounts

1. Run `docker compose up --build`. Open http://localhost:8080 in two separate browser profiles. Register different usernames and sign in. For a physical phone use the HTTPS configuration in [FOUNDATION.md](FOUNDATION.md).
2. In one profile choose **+ Group** and enter a unique name such as OS-Lab. In the other, wait up to ten seconds for the public list to refresh, then join. Send a message each way. **Chats** closes the live connection and retains membership. **Leave group** removes membership.
3. Search for the other username and start a private chat. Verify both fingerprints with the other person before enabling sends. The inbox shows activity and an unread counter without quoting private text. A public group is open to anyone with a signed-in account, including its earlier history.
4. Use **+** beside the message field. Choose a lifetime for the next send, or attach a PNG, JPEG, TXT or PDF with the 32 MiB transfer cap. A file is sent on its own. Any draft stays for the next message. Tap the file in the other profile to download. Check a 30-second message in both profiles after expiry and after reopening.

## Interfaces and rationale

- `frontend/RoomList.jsx` accepts `api`, `offline` and `onSelect`. It returns a room with `id`, `name`, `displayName` and `type`. The C join uses the internal name. The UI uses the other username for private rooms. Only username search is exposed.
- `backend/conversations.js` registers the authenticated routes below. Creation locks the rooms table for the count and insert. The unique sorted pair prevents two private rooms when both people start the same chat. Public join and leave exclude private rooms.
- PostgreSQL message IDs drive the cursor and monotonically increasing read position. The daemon can reuse a sequence after restart. A live echo has no database ID yet, so `chatProtocol.js` reconciles it against a new stored row using room, sequence, sender and message content. History loads 50 rows at a time. The open view marks a visible conversation read near the bottom.
- `frontend/SharedItems.jsx` integrates timers and downloads into LiveChat. The server stages the payload in PostgreSQL and sends an opaque reference through the same C delivery path. The existing sender saves the C echo once. A trigger binds the staged record by reference, room and sender inside that insert. A deferred foreign key allows the trigger to refer to the new ID. The client reloads metadata from authenticated history. No file bytes go to the C daemon.
- The API excludes expired data from history, inbox counters, previews and file downloads immediately. C timer ticks prompt due sweeps with a one-minute fallback and a startup sweep. Deleting a message cascades to its file. Unlinked legacy items expire after 15 minutes and chunked transfers after 30 minutes. The service worker excludes authenticated requests and API routes.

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

## Integrated limits and verification

- The API and C daemon allow 512 named rooms. Leaving a room retains its slot.
- The UI uses `/rooms/:room/transfers`, then `/:ref/part/:part`, `/:ref/finish` or `/:ref/cancel`. Part reads require authentication, membership and a nonexpired message. The legacy 5 MiB file path remains available for groups. Private attachments use client encryption. No malware scanner is included.
- Timers offer 30 seconds, five minutes, one hour or one day. Downloads and backups can persist. See [VIVA.md](VIVA.md) for key verification and recovery limits.
- Run `backend/live.js` and `tests/browser.py` only against separate disposable local stacks. They create accounts and modify test records. Preserve your working database and key volume.
