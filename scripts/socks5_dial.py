"""Minimal cross-platform SOCKS5 ProxyCommand helper for OpenSSH on Windows."""
import os
import socket
import struct
import sys
import threading

SOCKS_ADDR = os.environ.get("SOCKS_ADDR", "127.0.0.1:7897")
PROXY_HOST, _port = SOCKS_ADDR.rsplit(":", 1)
PROXY_PORT = int(_port)


def recv_exact(sock: socket.socket, n: int) -> bytes:
    buf = b""
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise RuntimeError("EOF before receiving expected bytes")
        buf += chunk
    return buf


def pump_stdin(sock: socket.socket) -> None:
    try:
        fd = sys.stdin.fileno()
        while True:
            data = os.read(fd, 65536)
            if not data:
                break
            sock.sendall(data)
    except Exception:
        pass
    finally:
        try:
            sock.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def main() -> None:
    host, port = sys.argv[1], int(sys.argv[2])
    s = socket.create_connection((PROXY_HOST, PROXY_PORT), timeout=25)
    s.sendall(b"\x05\x01\x00")
    if recv_exact(s, 2) != b"\x05\x00":
        raise RuntimeError("SOCKS5 greeting rejected")
    raw = host.encode("utf-8")
    s.sendall(b"\x05\x01\x00\x03" + bytes([len(raw)]) + raw + struct.pack(">H", port))
    head = recv_exact(s, 4)
    if head[1] != 0:
        raise RuntimeError(f"SOCKS5 connect error: {head[1]}")
    atyp = head[3]
    if atyp == 1:
        recv_exact(s, 4)
    elif atyp == 3:
        recv_exact(s, recv_exact(s, 1)[0])
    else:
        recv_exact(s, 16)
    recv_exact(s, 2)

    threading.Thread(target=pump_stdin, args=(s,), daemon=True).start()
    try:
        while True:
            data = s.recv(65536)
            if not data:
                break
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
    except Exception:
        pass


if __name__ == "__main__":
    main()
