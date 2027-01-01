# SEKRET · CC323L V10 · local integration

## Trace a message aloud

1. The React PWA signs in over HTTP. Express verifies bcrypt, signs a one-hour JWT and checks the account's session epoch. Caddy forwards /ws. The gateway requires authentication before joining, checks PostgreSQL membership and opens a loopback TCP session. A username has one active chat session. One socket can join one room at a time.
2. For a direct chat the browser checks the pinned keys and seals room, sender and text. For a group the text is readable to the service. The gateway frames USER, JOIN and MSG with four-byte big-endian lengths. TCP can split a frame or combine several. Readiness means a read can make progress, never that a whole message is present.
3. The epoll thread validates a complete frame, takes a membership snapshot and adds a job to the room's FIFO. Its worker assigns a sequence and queues the broadcast for each peer, including the sender. Writes stay on the event loop.
4. The gateway sends the live event to each browser. Only the sender path matches its C echo and writes the database row. REST also goes through C. A file sends a reference through C, with its bytes in authenticated PostgreSQL-backed parts. Presence comes from connected room sessions. A visible chat near the bottom advances its read cursor.
5. If C is down a new send fails. On reconnect the client rejoins and reconciles recent history. Distinguish a C echo from a durable commit or a human read. Delivery and persistence are separate steps. A database failure after a broadcast can leave a live-only message. PostgreSQL IDs order stored pages. In the single Express process, backend/room-write.js admits one C-send-through-commit operation per room so concurrent senders cannot race to insert in reverse order. It never assigns sequence numbers or broadcasts. Admission is bounded at 320 per room and 640 overall. Queued operations older than five seconds fail when dequeued. A second gateway process would need coordination. C sequences restart with the daemon.

## C changes to rehearse against PR #11

- **server/common.h** raises MAX_CLIENTS from 50 to 320, MAX_ROOMS to 512 and adds the expiry callback. Unchanged client.c and room.c use those constants for registration, membership arrays, searches and snapshot bounds. Stable ClientId values prevent an old job targeting a reused descriptor.
- **server/network.c** — network_init checks at least 336 file descriptors and configures a timerfd. open_listener_socket uses a backlog of 320. network_run waits on up to 128 ready events per batch. accept_pending_clients handles up to 64 accepts and handle_peer_read makes up to eight receive attempts per turn. Level-triggered epoll revisits ready sockets. These budgets keep one hot socket from monopolizing a turn.
- **server/network.c** — network_queue_frame copies the header and payload under the network mutex, then wakes the event loop on an empty-to-nonempty transition. wake_event_loop retries EINTR. A partial send retains its offset until EPOLLOUT. At 320 frames a lagging peer is marked for closure. network_shutdown closes the timer and peer descriptors. The wire limits stay 640 payload bytes and 512 message bytes.
- **server/server.c** — run_server starts four workers. handle_frame registers one internal WATCH EXPIRY connection. expiry_tick signals Express every two seconds. handle_disconnect clears the subscription. PostgreSQL time filters enforce expiry even before physical deletion. backend/expiry.js runs due sweeps plus a fallback. Cascades remove associated files. Offline copies can survive.
- **server/worker_pool.c** changes the queue bound to 320 jobs per worker. Trace worker_pool_submit → worker. Choosing room.id % count always selects the same consumer for a room. The producer returns failure on a full queue and submit_message replies ERR BUSY. The consumer tests the empty-and-running predicate in a while loop, releases the mutex atomically while waiting, rechecks after waking and handles the copied job outside the lock. Shutdown signals, drains and joins workers.

**Practice** — Rewrite the circular queue tail and head calculations. Trace two sends to room 5 and one to room 1. Explain why four workers need not give four-way parallelism here. Predict what breaks if the consumer uses if instead of while, or the sender discards a short write.

## Measurements on isolated Linux

Each run starts a fresh C daemon, identifies 200 actual loopback sockets with USER and keeps a separate expiry observer. The harness sends an overlapping burst per round, reads every expected echo, checks sender, room, unique payload and consecutive sequence, then compares recipient order. It aborts and rejoins 20 peers midway. These are TCP identities. Authentication and browsers were tested separately.

| Rooms | Sent | Delivered | Failures | Sends/s | p50 / p95 ms | CPU, one core | RSS start → end KiB | Wall time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [10](evidence/tcp.json) | 4,000 | 80,000 | 0 | 2,382 | 61.19 / 100.13 | 51.21% | 3,968 → 46,936 | 4.023 s |
| [1](evidence/one-room.json) | 600 | 120,000 | 0 | 544 | 224.35 / 408.78 | 60.71% | 3,968 → 45,404 | 3.454 s |

Latency includes Python reader scheduling. Throughput and CPU cover active send/receive rounds. RSS leveled off for the last five samples in the ten-room test. These short runs cannot establish long-term memory stability. Five thread IDs, epoll and timerfd are recorded in each file.

## Reproduce

Use Docker Compose v2 and `docker compose up --build` at the root. Open http://localhost:8080 in two browser profiles. Create separate accounts, join the same public group and send messages in both directions. Search by username for private chat. Verify both fingerprints in person. Try a file and a 30-second lifetime, then reopen history. Use `docker compose down` to stop. Keep pgdata and keys together.

On Linux with GCC, pthreads, procps, Python 3 and Node 22, run from the root.

```sh
make clean
make check CFLAGS="-std=c11 -Wall -Wextra -Wpedantic -Werror -g"
python3 tests/load.py ./sekret_server
python3 tests/load.py ./sekret_server --one-room
(cd frontend && npm ci && npm test && npm run build)
(cd backend && npm ci && npm test)
```

The last command alone skips live cases. [CI](.github/workflows/foundation.yml) supplies TEST_C_PORT and TEST_DATABASE_URL inside an isolated Compose project, runs live.js, then exercises the UI on fresh volumes. Never apply the CI teardown to your own data. For the browser test use Python Playwright with Chromium and `python3 tests/browser.py` on a fresh disposable stack. For the failure drill keep the DB and test password, stop only the C process, run `node backend/live.js offline`, restart all three processes and run `node backend/live.js restart` after the initial live run.

**Observed locally** — strict build and smoke passed. ASan/UBSan passed smoke and [200-peer load](evidence/sanitized.json) with leak detection disabled. Backend 32/32 including unit fixtures and live database and C checks. Separate real integration checks verified login, rejection of unauthorized access, pagination, ten concurrent-pair messages matching C sequence order in history, 503 on C outage, retained rows across process and PostgreSQL restarts, recovery replay rejection, read state, expiry, cancellation and attachment integrity. Frontend 13/13 and production build passed with a bundle-size warning. Chromium exercised splash, registration, group discovery, presence, private messages in both directions, file bytes, 30-second expiry, offline/reconnect, key replacement, account recovery, manifest and service worker. Layout checks covered 320×568, 375×667, 390×844, 412×915, 430×932, 768×1024, 1366×768 and 667×326. Physical installation and virtual keyboards remain unverified.

## Privacy boundaries

- Account security generates a 24-byte random recovery credential after checking the password. Keep the displayed code offline. Only the bcrypt hash is stored. Password reset atomically consumes the code. Logout and recovery advance the session epoch and close active chat. Rate limits apply, including five registrations per IP per 15 minutes. Phone onboarding is disabled pending an authorized SMS provider and server challenge flow.
- Direct chats use TweetNaCl box (Curve25519, XSalsa20, Poly1305) with a fresh nonce. Each browser generates a key pair, publishes only its public key and wraps the secret in IndexedDB using a non-exportable Web Crypto AES-GCM key. Compare both SHA-256 fingerprints outside the app before confirming. The browser pins the contact key and checks again before sending. A changed identity requires re-verification. Envelopes include room and sender. The 512-byte wire limit includes encoding and authentication overhead.
- Private files use a random key per file and authenticated secretbox parts with encrypted indexes. The filename, key and size are inside a box. The server can still see transfer size, room, participants, timing and opaque references. The authenticated transfer route uses 256 KiB parts, digests and quotas. The 32 MiB cap is a configured bound. The browser check used a 360,000-byte private file. Downloads assemble in memory.
- One active key per account. Losing browser storage or replacing a device key can make old messages and files unreadable. Recovery restores account access only. The sender and recipient can read their conversation. Prior plaintext rows are not retroactively encrypted. Groups are server-readable. These primitives do not provide forward secrecy or a full messaging ratchet. The app protocol has no independent audit. Trust in the delivered JavaScript and a safe browser profile is required. Never use sensitive data for this demo.

## Provenance and review

[PR #12](https://github.com/hahmadar007-cmd/Sekret/pull/12) targets #11. The existing ancestry is #6 `b11b05d` → #7 `cb10c77` → #8 `ae59365` → #11 `3830356`. #10 has the same head as #8. #9 `39d91b2` diverged. The additive schema was applied twice over its schema with an existing user, room, membership and message retained. Its branch was left intact. Selected changes from `dc0323f` were adapted and tested without merging hosting or unrelated release work.

The original project credits Qasim with server setup, HTTP bridge and app foundation, Ahmad with networking and live chat and Hadi with rooms and sequencing. The auth/privacy assignment was Muzammil's. The following integration changes are under mQ-beep with OpenAI Codex assistance for implementation, testing and documentation. Assignment ownership is separate from authorship. Run `git log --format='%h %an %s' 3830356..HEAD` for this branch's full integration list.

- [e5178568](https://github.com/hahmadar007-cmd/Sekret/commit/e51785688f619c9752c29246a417d20bd295222e) bound 320 TCP peers, shard room work and verify 200 concurrent clients
- [9a9d1045](https://github.com/hahmadar007-cmd/Sekret/commit/9a9d10453c65ed6fea83bc16b16137a558ca5ed8) revoke sessions, rotate recovery codes and enforce private envelopes and transfers
- [13d165cc](https://github.com/hahmadar007-cmd/Sekret/commit/13d165cca13c66618f369162c7c2e5d4e4f3177f) verify device keys, encrypt private chat and files, and complete recovery UX
- [e2f1f992](https://github.com/hahmadar007-cmd/Sekret/commit/e2f1f992fba630bcdece3c52f9d74c19b1f42b6d) exercise concurrent TCP, sanitizers and Chromium on disposable Compose services
- [ca7972e2](https://github.com/hahmadar007-cmd/Sekret/commit/ca7972e256a84f9b88427c14e04c2d93b8bc6a2d) keep concurrent writes in daemon order and verify stored history
