# SEKRET Live Chat & Real-Time Presence

Ahmad's Sprint 3 contribution. Connects the mobile-first React chat interface (`frontend/LiveChat.jsx`) to the Sprint 2 authenticated WebSocket gateway (`/ws`), preserving the 4-tier Operating Systems architecture:

```
React Frontend (LiveChat.jsx)
  -> Node.js WebSocket Gateway (/ws, ActiveSessionRegistry)
  -> Linux C Server (epoll, pthread worker pool, room sequence ordering)
  -> PostgreSQL (authenticated history & confirmed message persistence)
```

The C server remains the single authority for message delivery, room broadcasting, and per-room sequence numbering.

## Component Interface

`frontend/Conversations.jsx` discovers `frontend/LiveChat.jsx` automatically at build time via `import.meta.glob`:

```jsx
export default function LiveChat({
  room,
  session,
  api,
  offline,
  encryptMessage,
  decryptMessage,
})
```

### Shared Room Contract (Hadi — `RoomList.jsx`)

`room.name` is mandatory and used as the backend room identifier for both `/ws` (`join`) and REST history (`GET /api/rooms/:room/messages`):

```json
{
  "id": "database-room-id",
  "name": "general",
  "displayName": "General",
  "type": "group"
}
```

### Encryption Hooks (Muzammil)

`LiveChat` accepts optional `encryptMessage(plaintext, room)` and `decryptMessage(ciphertext, room)` props (or `room.decrypt`). When omitted, text passes through unchanged and no unsupported privacy indicators are displayed.

## WebSocket Lifecycle & Presence

1. **URL selection**: `buildWebSocketUrl()` in `frontend/chatProtocol.js` chooses `wss://` under HTTPS and `ws://` under HTTP using `location.host`, connecting to `/ws`. Tokens are **never** placed in WebSocket URLs.
2. **Authentication**: On `open`, sends `{"type":"auth","token":session.token}` and waits for `auth_ok` within `8000 ms`.
3. **Room join & presence**: Sends `{"type":"join","room":room.name,"presence":true}` and keeps sending disabled until `joined` is received.
4. **Real-time presence**: `ActiveSessionRegistry.getOnlineUsersInRoom(room)` in `backend/websocket/connection.js` tracks active non-closed sessions per room. Subscribed clients receive:

```json
{
  "type": "presence",
  "room": "general",
  "online": ["alice", "bob"],
  "count": 2
}
```

on `join`, `leave`, and socket disconnect.

5. **Reconnection**: Transient disconnects trigger bounded exponential backoff (`1s` to `15s` + up to `250ms` jitter, max `8` attempts), automatically re-authenticating and rejoining `room.name`. Fatal auth/membership errors (`invalid_token`, `token_in_url_forbidden`, `unauthenticated`, `not_a_member`, `invalid_room`) stop automatic retries and surface an accessible error with a manual Reconnect action.
6. **Teardown**: Switching rooms, signing out, or unmounting sends `{"type":"leave"}`, closes the WebSocket, clears timers, and aborts pending history fetches.

## Delivery States & Duplicate Prevention

- **Pending**: Added locally when submitted; never claimed as delivered before server confirmation.
- **Confirmed**: Matched 1-to-1 by `applyIncomingBroadcast()` against the oldest pending outgoing message for `(room, username, wireText)`, assigning the C-server `sequence`. Duplicate `(room, sequence, username, text)` frames are ignored.
- **Uncertain**: If the connection drops or times out while a message is `pending`, `markPendingUncertainOnDisconnect()` marks it `uncertain` and **never** automatically resends it, avoiding duplicate deliveries.
- **Failed**: Validation or immediate send errors mark the message `failed`.

## Message Composition & Mobile UX

- Respects the C server's single-line `512`-byte UTF-8 limit (`validateAndNormalizeDraft()` joins `\r`/`\n` with spaces and displays a live byte counter).
- Supports emoji quick-insertion, `Load older messages` cursor pagination (`nextCursor` -> `before`), auto-scroll when near the bottom, and an unread-message jump pill when scrolled up.
- Uses `visualViewport` (`--visible`) and `env(safe-area-inset-bottom)` for mobile software-keyboard handling, styled with SEKRET's design tokens (`#253D2C`, `#2E6F40`, `#68BA7F`, `#CFFFDC`).

## Verification

- Frontend unit tests: `cd frontend && npm test` (`frontend/checks.test.js` — 9 tests covering URL building, 512-byte/multiline/emoji validation, backoff, room isolation, duplicate prevention, and disconnect uncertainty).
- Backend WebSocket & presence tests: `cd backend && npm test` (`backend/test/websocket.test.js` — includes room-isolated presence and simultaneous message ordering tests).
- Full stack (Linux/Docker): `docker compose up --build` from repository root.

### Module Layout

```
frontend/LiveChat.jsx            Mobile-first real-time chat UI component
frontend/chatProtocol.js         WebSocket URL, draft validation, backoff & reconciliation helpers
frontend/style.css               SEKRET LiveChat responsive & keyboard-aware styles
frontend/checks.test.js          Frontend protocol & validation unit tests
frontend/docs/live-chat.md       This document
backend/websocket/connection.js  ActiveSessionRegistry.getOnlineUsersInRoom()
backend/websocket/gateway.js     Opt-in room presence broadcasts on join/leave/disconnect
backend/docs/websocket.md        Updated WebSocket gateway & presence protocol spec
backend/test/websocket.test.js   WebSocket presence & ordering tests
```
