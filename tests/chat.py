"""Interactive terminal client for the Sprint 1 length-prefixed protocol."""

import argparse
import select
import socket
import struct
import sys

FRAME_LIMIT = 640


def print_frames(buffer):
    while len(buffer) >= 4:
        length = struct.unpack_from("!I", buffer)[0]
        if length == 0 or length > FRAME_LIMIT:
            raise ValueError("Server sent an invalid frame length")
        if len(buffer) < 4 + length:
            return
        print(buffer[4 : 4 + length].decode("utf-8", errors="replace"), flush=True)
        del buffer[: 4 + length]


def chat(port):
    buffer = bytearray()
    with socket.create_connection(("127.0.0.1", port)) as peer:
        print("Commands: USER <name>, JOIN <room>, MSG <text>, LEAVE")
        while True:
            readable, _, _ = select.select([peer, sys.stdin], [], [])
            if peer in readable:
                data = peer.recv(4096)
                if not data:
                    print("Server closed the connection.")
                    return
                buffer.extend(data)
                print_frames(buffer)

            if sys.stdin in readable:
                line = sys.stdin.readline()
                if not line:
                    return
                payload = line.rstrip("\r\n").encode("utf-8")
                if not 0 < len(payload) <= FRAME_LIMIT:
                    print("Enter a command between 1 and 640 bytes.", file=sys.stderr)
                    continue
                peer.sendall(struct.pack("!I", len(payload)) + payload)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", type=int, nargs="?", default=5555)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("port must be between 1 and 65535")

    try:
        chat(args.port)
    except KeyboardInterrupt:
        print()
    except (OSError, ValueError) as error:
        print(f"Client: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
