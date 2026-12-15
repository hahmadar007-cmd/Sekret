# Sekret

Sekret is a C chat server for the Operating Systems Lab. The Sprint 1 build runs on Ubuntu (including WSL 2) and uses POSIX sockets, Linux `epoll`, and a pthread worker pool once the team modules are integrated.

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

The setup build accepts and closes TCP connections to verify listener startup. It watches for `SIGINT` and `SIGTERM` and closes its descriptors on exit. `make check` tests TCP connections, a conflicting bind, invalid ports, and shutdown. GitHub Actions runs the same check on pull requests to `main`.

When `network.c`, `client.c`, `room.c`, and `worker_pool.c` are all present, `make` builds the chat server. In that build the check covers framed input, two-room isolation, message order, leaving, invalid lengths, and abrupt disconnects. The setup branch can compile-check the integration code before those modules arrive.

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

## Team branches

| Branch | Owner | Files |
|---|---|---|
| `feature/server-setup` | Qasim | `main.c`, `server.c`, shared headers, Makefile, tests, CI and integration |
| `feature/networking` | Ahmad | `network.c`, `client.c` |
| `feature/chat-rooms` | Hadi | `room.c` |
| `feature/worker-pool` | Muzammil | `worker_pool.c` |

After the setup PR is reviewed and merged, bring `main` into your feature branch to get the headers. Run `make check` before pushing, then open a pull request against `main` for another teammate to review.

## AI usage

OpenAI Codex assisted with the interface draft, server setup, build configuration, documentation, and smoke tests.
