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
    if os.name == "nt":
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)

    if len(sys.argv) < 3:
        raise SystemExit("Usage: socks5_dial.py <host> <port>")
    host = sys.argv[1].strip()
    try:
        port = int(sys.argv[2])
    except ValueError as exc:
        raise SystemExit(f"Invalid port: {sys.argv[2]!r}") from exc
    if not host or not (1 <= port <= 65535):
        raise SystemExit(f"Invalid target: {host!r}:{port}")
    raw = host.encode("utf-8")
    if len(raw) > 255:
        raise SystemExit(f"Target hostname exceeds SOCKS5 255-byte limit ({len(raw)} bytes)")
    s = socket.create_connection((PROXY_HOST, PROXY_PORT), timeout=25)
    try:
        s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    except OSError:
        pass
    s.sendall(b"\x05\x01\x00")
    if recv_exact(s, 2) != b"\x05\x00":
        s.close()
        raise RuntimeError("SOCKS5 greeting rejected")
    s.sendall(b"\x05\x01\x00\x03" + bytes([len(raw)]) + raw + struct.pack(">H", port))
    head = recv_exact(s, 4)
    if head[1] != 0:
        s.close()
        raise RuntimeError(f"SOCKS5 connect error: {head[1]}")
    atyp = head[3]
    if atyp == 1:
        recv_exact(s, 4)
    elif atyp == 3:
        recv_exact(s, recv_exact(s, 1)[0])
    else:
        recv_exact(s, 16)
    recv_exact(s, 2)
    s.settimeout(None)

    threading.Thread(target=pump_stdin, args=(s,), daemon=True).start()
    out_fd = sys.stdout.fileno()
    try:
        while True:
            data = s.recv(65536)
            if not data:
                break
            view = memoryview(data)
            while view:
                written = os.write(out_fd, view)
                view = view[written:]
    except Exception:
        pass
    finally:
        try:
            s.close()
        except OSError:
            pass


if __name__ == "__main__":
    main()
