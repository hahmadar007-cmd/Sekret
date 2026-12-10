"""Local TCP tests for the setup listener and the integrated chat server."""

import argparse
from contextlib import ExitStack, contextmanager
from pathlib import Path
import select
import signal
import socket
import struct
import subprocess
import time

HOST = "127.0.0.1"
FRAME_LIMIT = 640


def connect(port):
    return socket.create_connection((HOST, port), timeout=2)


@contextmanager
def running_server(binary, shutdown_signal):
    with socket.socket() as reservation:
        reservation.bind((HOST, 0))
        port = reservation.getsockname()[1]

    with subprocess.Popen(
        [binary, str(port)], stdout=subprocess.PIPE, stderr=subprocess.PIPE
    ) as process:
        try:
            deadline = time.monotonic() + 5
            while True:
                try:
                    with connect(port):
                        break
                except ConnectionRefusedError:
                    if process.poll() is not None:
                        _, stderr = process.communicate()
                        raise AssertionError(stderr.decode()) from None
                    if time.monotonic() >= deadline:
                        raise AssertionError("Server did not open its listening port") from None
                    time.sleep(0.025)
            yield port
            process.send_signal(shutdown_signal)
            stdout, stderr = process.communicate(timeout=5)
            assert process.returncode == 0, (process.returncode, stdout, stderr)
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()


def verify_setup(port, binary):
    with ExitStack() as clients:
        peers = [clients.enter_context(connect(port)) for _ in range(8)]
        for peer in peers:
            assert peer.recv(1) == b"", "Setup listener must accept and close"

    conflict = subprocess.run([binary, str(port)], capture_output=True, timeout=3)
    assert conflict.returncode != 0
    assert b"setup listener" in conflict.stderr

    with connect(port) as peer:
        assert peer.recv(1) == b"", "Listener stopped after a second bind attempt"


def frame(payload):
    return struct.pack("!I", len(payload)) + payload


def receive_exact(peer, length):
    data = bytearray()
    while len(data) < length:
        chunk = peer.recv(length - len(data))
        if not chunk:
            raise AssertionError("Connection closed inside a frame")
        data.extend(chunk)
    return bytes(data)


def receive_frame(peer):
    length = struct.unpack("!I", receive_exact(peer, 4))[0]
    assert 0 < length <= FRAME_LIMIT
    return receive_exact(peer, length)


def expect_reply(peer, command, expected):
    peer.sendall(frame(command))
    assert receive_frame(peer) == expected, command


def expect_quiet(peer):
    assert not select.select([peer], [], [], 0.2)[0], "Unexpected room data"


def verify_chat(port):
    with connect(port) as alice, connect(port) as bob, connect(port) as eve:
        registration = frame(b"USER alice")
        alice.sendall(registration[:2])
        alice.sendall(registration[2:] + frame(b"JOIN os"))
        assert receive_frame(alice) == b"OK USER"
        assert receive_frame(alice) == b"OK JOIN os"

        expect_reply(bob, b"USER bob", b"OK USER")
        expect_reply(bob, b"JOIN os", b"OK JOIN os")
        expect_reply(eve, b"USER eve", b"OK USER")
        expect_reply(eve, b"JOIN other", b"OK JOIN other")
        expect_reply(alice, b"MSG " + b"x" * 513, b"ERR BAD_MESSAGE")
        expect_reply(eve, b"NO_SUCH_COMMAND", b"ERR BAD_COMMAND")

        alice.sendall(frame(b"MSG first message") + frame(b"MSG second"))
        for peer in (alice, bob):
            assert receive_frame(peer) == b"MSG os 1 alice first message"
            assert receive_frame(peer) == b"MSG os 2 alice second"
        expect_quiet(eve)

        expect_reply(bob, b"LEAVE", b"OK LEAVE")
        expect_reply(alice, b"MSG after leave", b"MSG os 3 alice after leave")
        expect_quiet(bob)

        with connect(port) as invalid:
            invalid.sendall(struct.pack("!I", FRAME_LIMIT + 1))
            assert invalid.recv(1) == b"", "Invalid frame length must close the peer"

        with connect(port) as disconnected:
            expect_reply(disconnected, b"USER temp", b"OK USER")
            expect_reply(disconnected, b"JOIN os", b"OK JOIN os")
            disconnected.sendall(frame(b"MSG incomplete")[:5])

        expect_reply(alice, b"MSG still here", b"MSG os 4 alice still here")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("setup", "chat"), required=True)
    parser.add_argument("binary", type=lambda path: str(Path(path).resolve()))
    args = parser.parse_args()

    for port in ("0", "65536", "-1", "+80", "foo", " 80", ""):
        result = subprocess.run([args.binary, port], capture_output=True, timeout=3)
        assert result.returncode != 0 and b"Usage:" in result.stderr, port

    with running_server(args.binary, signal.SIGINT) as port:
        if args.mode == "chat":
            verify_chat(port)
        else:
            verify_setup(port, args.binary)

    with running_server(args.binary, signal.SIGTERM):
        pass

    print(f"Smoke tests passed ({args.mode} mode)")


if __name__ == "__main__":
    main()
