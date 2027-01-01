"""Linux-only. Starts its own disposable loopback daemon, never a live listener."""
import asyncio as aio
import json
import os
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path

N = 200
ROOMS, ROUNDS = (1, 3) if "--one-room" in sys.argv else (10, 20)
clock = time.monotonic


async def receive(reader):
    size = int.from_bytes(await reader.readexactly(4), "big")
    assert 0 < size <= 640
    return (await reader.readexactly(size)).decode()


def send(writer, payload):
    data = payload.encode()
    writer.write(struct.pack("!I", len(data)) + data)


async def run(pid, port):
    proc = Path("/proc", str(pid))

    def usage():
        ticks = (proc / "stat").read_text().split()
        return (int(ticks[13]) + int(ticks[14])) / os.sysconf("SC_CLK_TCK")

    def rss():
        return int((proc / "status").read_text().split("VmRSS:")[1].split()[0])

    async def join(i):
        reader, writer = await aio.open_connection("127.0.0.1", port)
        send(writer, f"USER bench{i}")
        assert await receive(reader) == "OK USER"
        send(writer, f"JOIN lab{i % ROOMS}")
        assert await receive(reader) == f"OK JOIN lab{i % ROOMS}"
        return reader, writer

    control, watcher = await aio.open_connection("127.0.0.1", port)
    send(watcher, "WATCH EXPIRY")
    assert await receive(control) == "OK WATCH"
    assert await receive(control) == "EXPIRE"
    peers = await aio.gather(*(join(i) for i in range(N)))
    threads = subprocess.check_output(["ps", "-T", "-p", str(pid)], text=True)
    fds = [os.readlink(p) for p in (proc/"fd").iterdir()]
    assert "anon_inode:[eventpoll]" in fds and "anon_inode:[timerfd]" in fds
    samples, latency, seq = [rss()], [], [0] * N
    width = N // ROOMS
    elapsed = cpu = 0
    for step in range(ROUNDS):
        if step == ROUNDS // 2:
            for i in range(20):
                peers[i][1].transport.abort()
            await aio.sleep(.15)
            peers[:20] = await aio.gather(*(join(i) for i in range(20)))
        start, before = clock(), usage()
        sent = {}
        for i, (_, w) in enumerate(peers):
            key = f"{step}-{i}"
            sent[key] = clock()
            send(w, "MSG " + key)

        async def verify(i, reader):
            seen = set()
            ordered = []
            for _ in range(width):
                kind, room, number, user, key = (await receive(reader)).split()
                latency.append((clock()-sent[key])*1000)
                sender = int(key.split("-")[1])
                assert kind == "MSG" and room == f"lab{i % ROOMS}"
                assert sender % ROOMS == i % ROOMS and user == f"bench{sender}"
                assert int(number) == seq[i]+1 and key not in seen
                seq[i] += 1
                seen.add(key)
                ordered.append(key)
            return ordered

        results = await aio.gather(*(verify(i, pair[0]) for i, pair in enumerate(peers)))
        assert all(order == results[i % ROOMS] for i, order in enumerate(results))
        cpu += usage()-before
        elapsed += clock()-start
        samples.append(rss())
    for r,w in peers:
        send(w, "LEAVE")
        assert await receive(r) == "OK LEAVE"
        w.close()
    watcher.close()
    latency.sort()
    print(json.dumps(dict(scope="isolated Linux TCP, USER identities", clients=N, rooms=ROOMS,
        sent=N*ROUNDS, deliveries=len(latency), reconnects=20, failures=0,
        wall_seconds=round(clock()-started,3), workload_seconds=round(elapsed,3),
        messages_per_second=round(N*ROUNDS/elapsed), daemon_cpu_one_core_percent=round(100*cpu/elapsed,2),
        p50_ms=round(latency[len(latency)//2],2), p95_ms=round(latency[int(.95*len(latency))],2),
        rss_kib_by_round=samples, ps_T=threads.splitlines(), epoll=True,timerfd_tick=True),indent=2))


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run with assertions enabled")
    with socket.socket() as reserve:
        reserve.bind(("127.0.0.1",0))
        port = reserve.getsockname()[1]
    started = clock()
    proc = subprocess.Popen([sys.argv[1], str(port)],stdout=subprocess.DEVNULL)
    try:
        time.sleep(.25)
        aio.run(aio.wait_for(run(proc.pid,port),90))
    finally:
        proc.terminate()
        assert proc.wait(timeout=5) == 0
