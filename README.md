# Sekret

## Sprint 3 local integration · UMT V10

Run `docker compose up --build` from this directory. Open http://localhost:8080 in **two separate browser profiles**, create distinct usernames, then sign in. Try a public group first. For a private conversation, search for the other username and compare both device fingerprints in person before confirming. Generate a single-use recovery code under Account security and keep it offline. Stop with `docker compose down` to retain the data and local keys.

Read [VIVA.md](VIVA.md) for the message path, C changes, benchmarks, recovery and encryption limits. [Conversations](CONVERSATIONS.md) covers rooms, history, unread counts, timed messages and attachments. [Foundation](FOUNDATION.md) records the earlier app design and service layout. Use disposable lab data. SMS is disabled. Physical installation, an independent security review and teammate review are pending.

Linux verification covered 32 backend and 13 frontend tests, production build, two browser profiles, PostgreSQL restart and a real daemon outage. Two 200-peer TCP runs recorded 80,000 and 120,000 verified deliveries. See [raw samples](evidence/). The browser integration and capacity tests are separate.

Sekret is a C chat server for the Operating Systems Lab. The Sprint 1 build runs on Ubuntu (including WSL 2) and uses POSIX sockets, Linux `epoll`, and a pthread worker pool.

## Build and run on Ubuntu WSL

Install the tools if they are missing:

```bash
sudo apt update
sudo apt install build-essential python3 valgrind
```

From the repository root:

```bash
make
make check
./sekret_server          # 127.0.0.1:5555
./sekret_server 6060     # optional port
```

`make check` exercises the full server, including room isolation, delivery order, invalid frames, disconnects and shutdown. Pull requests run the same check. See [backend setup](backend/README.md) for PostgreSQL, login, WebSockets and history.

## Terminal chat demo

With the chat build running, open two WSL terminals and run `python3 tests/chat.py` in both. In the first terminal enter:

```text
USER alice
JOIN os
```

In the second terminal enter:

```text
USER bob
JOIN os
MSG Hello from Bob
```

Both receive `MSG os 1 bob Hello from Bob` when this is the first message in the room. A third client in another room receives no copy. Send `LEAVE` to leave a room. Use Ctrl+D or Ctrl+C to close the terminal client.

In another terminal, `ps -T -p "$(pgrep -n -x sekret_server)"` lists server threads. For a memory check, start the server with `valgrind --leak-check=full --track-fds=yes --error-exitcode=1 ./sekret_server`, exercise the applicable build, then press Ctrl+C in the server terminal.

## C module interfaces

Use the shared declarations in `server/common.h`, `server/server.h`, `server/network.h`, `server/client.h`, `server/room.h`, and `server/worker_pool.h`. Discuss any interface change with all module owners before editing the headers.

- The networking module owns the sockets and calls the connection, frame, and disconnect callbacks on the epoll thread. Client registry calls stay on that thread. Network writes from a worker go through the bounded, thread-safe `network_queue_frame`.
- Each frame starts with a four-byte unsigned length in network byte order, followed by that many payload bytes. The limit is 640 bytes per frame and 512 bytes for message text. Names are one to 32 ASCII letters, digits, underscores, or hyphens.
- Commands are `USER <name>`, `JOIN <room>`, `MSG <text>`, and `LEAVE`. Replies use `OK USER`, `OK JOIN <room>`, `OK LEAVE`, `ERR <code>`, and `MSG <room> <sequence> <username> <text>`.
- A client sets a username once per connection and can join one room at a time. Named rooms keep their IDs until shutdown. The job stores a snapshot of the room membership, and a room's messages use the same FIFO worker queue. The first message in each room is numbered 1.
- On shutdown, the server stops reading input, joins the worker threads, then releases sockets and room state.

## Contributions

Qasim set up the server and HTTP bridge, Ahmad contributed networking and WebSockets, and Hadi implemented room state and sequencing. OpenAI Codex assisted with setup, integration, workers, authentication, database code, tests and documentation.

