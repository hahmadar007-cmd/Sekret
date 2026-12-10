# Sekret

Terminal-based multi-client TCP chat server written in C using POSIX sockets, `epoll`, and `pthreads` (Operating Systems Lab project).

## Project Structure

```text
Sekret/
  server/
    main.c
    server.c
    server.h
    network.c
    network.h
    client.c
    client.h
    room.c
    room.h
    worker_pool.c
    worker_pool.h
    common.h
  tests/
  Makefile
  README.md
  .gitignore
```

## Team Branches

- `main` — Protected integration branch (merge via Pull Requests)
- `feature/server-setup` — Qasim (`main.c`, `server.c/h`, `common.h`, `Makefile`)
- `feature/networking` — Ahmad (`network.c/h`, `client.c/h`)
- `feature/chat-rooms` — Hadi (`room.c/h`)
- `feature/worker-pool` — Muzammil (`worker_pool.c/h`)
