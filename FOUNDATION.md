> Historical PR #7 handoff. See [VIVA.md](VIVA.md) for the integrated features, tests, security and local-only scope.

# SEKRET • Sprint 3 handoff

Qasim Valee · UMT Lahore · OS Lab V10

Start at the repository root with `docker compose up --build`. Open http://localhost:8080 and choose Create an account. Use a unique test username and a disposable password of at least eight characters. Use test data only. The Sprint 2 backend stores message bodies in plain text. Phone service, encryption, recovery and presence are outside this change.

## Services and configuration

Caddy serves the Vite build and forwards /api/*, /health and /ws. The API and web containers share the C daemon's network namespace to keep the existing listeners on 127.0.0.1. Only the Caddy ports are published. Browser traffic goes through Express. The C epoll loop owns sockets, pthread queues serialize each room's broadcasts, and the existing backend writes confirmed deliveries to PostgreSQL.

The keys job creates random local database and JWT secrets in a named volume on first start. Limit Docker access to trusted users. Preserve keys and pgdata together. The db health check precedes the idempotent schema and seed initialization. C must accept TCP before the API starts. Caddy waits for HTTP liveness. Check `docker compose ps`, `docker compose logs api` and /health. Stop with `docker compose down` to retain data. Never use down -v on a database you need.

For an HTTPS test host, follow deployment.env.example with real DNS and a trusted certificate. Forward the indicated ports for Caddy certificate issuance. Plain HTTP on another computer's LAN IP is insufficient for install testing. The default local service is for development. Before public use review the proxy rate limits (loopback currently shares a quota), sessions, storage and encryption with the backend owner.

For host development use Node 22, start C and follow backend/README.md to initialize PostgreSQL and start Express. Then run `cd frontend && npm ci && npm run dev`. For service worker checks use `npm run build && npm run preview`. Vite proxies API and WebSocket traffic during local development.

## Interfaces

- Qasim owns frontend/main.jsx, ui.jsx, style.css, api.js, the approved SVG splash, manifest and deployment. The form never stores credentials in browser storage. Refresh signs the user out. The only localStorage key is the splash preference. The service worker allows only public icons, logo and an offline document. Subsequent loads pick up an updated worker after old tabs close. Increment cacheName when public assets change.
- Hadi adds frontend/RoomList.jsx with a default component receiving api, offline and onSelect(room). Use api('/rooms/...') for authenticated history. Own room data, paging, attachments and expiry. Do not persist private data in the worker.
- Ahmad adds frontend/LiveChat.jsx with a default component receiving room, session, api and offline. Connect to /ws on location.host using wss under HTTPS. Send the existing auth frame with session.token, never a URL token. Clean up sockets on unmount. Own composer, connection status and presence. Agree on room.name with Hadi.
- Conversations.jsx discovers both optional files at build time. Rebuild after adding either file. No dummy rooms or simulated messages are supplied.
- Muzammil owns the authentication server, recovery and encryption. Existing POST /api/auth/register and /login use username and password. GET /api/auth/me confirms id and username before the shell opens. Public identity is username only. Never return phone numbers in search, profile, presence, message or room payloads.

### Proposed phone contract for Muzammil to review

All paths are relative to /api/auth. JSON over HTTPS. Missing GET /capabilities or anything other than {"phone":true} keeps sending disabled. Enable only once the complete service is ready.

| Method and path | Request | Successful response |
|---|---|---|
| POST /phone/start | {phone} in E.164 | {challengeId,retryAfterSeconds} |
| POST /phone/resend | {challengeId} | {challengeId,retryAfterSeconds} |
| POST /phone/verify | {challengeId,code} six digits as string | {token} for existing accounts or {ticket} for new accounts |
| POST /phone/username | {ticket,username} | {token} |

Issue short-lived, single-use challenges and registration tickets. Enforce retry limits, uniqueness and expiry on the server. Never echo the OTP. Use {error} with invalid_code, expired_code, username_taken (409) or rate_limited (429). Verify the token through the existing /me route. No phone numbers are sent while disabled.

## Validation and acceptance

Local Linux run on the integrated PR #6 code with Node 24, PostgreSQL 19 beta and Chromium. Strict make check passed. All 24 API tests passed including the direct C and PostgreSQL test. live.js passed send, offline and restart. Four client checks passed including phone normalization, search, username rules and icon sizes. Vite built the production client.

Chromium viewports in CSS pixels: 320×568, 360×800, 390×844, 430×932, 667×375, 768×1024 and 1440×900. Welcome and sign-in passed width checks. At 390×844 the first splash, repeat skip, reduced motion, country search, invalid number, disabled SMS, registration, duplicate name, invalid login, successful login, logout, offline warning and offline reload passed. No phone verification or physical install is claimed.

Device acceptance pending: install over HTTPS on iOS Safari and Android Chrome, reopen standalone, confirm safe-area insets, autofill, keyboard resizing and orientation, update after closing all tabs, test network loss and reconnect. Run real SMS, resend, expiry and username collision tests after backend integration.

ChatScope was evaluated as an interface reference. No ChatScope code is bundled. The UI uses React, Vite, Lucide React icons and libphonenumber-js under their upstream licenses. Codex assisted with the implementation, original campus illustration, test harness and documentation.
