#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Zero-Node local launcher for Brookesia UI Studio (Python 3 stdlib only).

Works out-of-the-box with ESP-IDF's bundled Python 3 on Windows, macOS, and Linux.
"""

from __future__ import annotations

import argparse
import functools
import http.server
import ipaddress
import mimetypes
import socket
import socketserver
import sys
import threading
import urllib.parse
import webbrowser
from pathlib import Path

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 5178
REQUIRED_ASSETS = (
    "index.html",
    "wasm/brookesia_gui_wasm.mjs",
    "wasm/brookesia_gui_wasm.wasm",
    "wasm/brookesia_gui_wasm.data",
)


def _is_ipv6_host(host: str) -> bool:
    try:
        return isinstance(ipaddress.ip_address(host), ipaddress.IPv6Address)
    except ValueError:
        return False


def _format_http_url(host: str, port: int) -> str:
    clean = f"[{host}]" if ":" in host and not host.startswith("[") else host
    return f"http://{clean}:{port}/"


class StudioRequestHandler(http.server.SimpleHTTPRequestHandler):
    """Static handler with symlink confinement, explicit WASM/MJS MIME types, and no-store cache."""

    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".wasm": "application/wasm",
        ".data": "application/octet-stream",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".ttf": "font/ttf",
    }

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Pragma", "no-cache")
        super().end_headers()

    def send_head(self):  # type: ignore[override]
        real_root = Path(self.directory).resolve()
        parsed_path = urllib.parse.urlsplit(self.path).path
        rel = urllib.parse.unquote(parsed_path or "/")
        if rel in ("", "/"):
            rel = "/index.html"
        rel = rel.lstrip("/")
        candidate = (real_root / rel)
        try:
            real_target = candidate.resolve(strict=True)
        except OSError:
            self.send_error(404, "File not found")
            return None

        # Reject symlinks/junctions escaping dist_dir and non-regular files
        try:
            real_target.relative_to(real_root)
        except ValueError:
            self.send_error(404, "File not found")
            return None
        if not real_target.is_file():
            self.send_error(404, "File not found")
            return None

        ctype = self.guess_type(str(real_target))
        try:
            f = open(real_target, "rb")
        except OSError:
            self.send_error(404, "File not found")
            return None
        try:
            stat = real_target.stat()
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(stat.st_size))
            self.end_headers()
            return f
        except Exception:
            f.close()
            raise

    def log_message(self, format: str, *args: object) -> None:
        return


class StudioTCPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    # Avoid Windows SO_REUSEADDR multi-bind weakening --strict-port
    allow_reuse_address = sys.platform != "win32"


class StudioTCPServerV6(StudioTCPServer):
    address_family = socket.AF_INET6


def resolve_dist_dir(explicit_dir: str | None) -> Path:
    if explicit_dir:
        return Path(explicit_dir).expanduser().resolve()
    script_dir = Path(__file__).resolve().parent
    candidates = [script_dir / "dist", script_dir.parent / "dist"]
    for candidate in candidates:
        if (candidate / "index.html").is_file():
            return candidate
    return candidates[0]


def bind_server(
    host: str, start_port: int, strict_port: bool, dist_dir: Path
) -> tuple[StudioTCPServer, int]:
    handler = functools.partial(StudioRequestHandler, directory=str(dist_dir))
    server_cls = StudioTCPServerV6 if _is_ipv6_host(host) else StudioTCPServer
    max_attempts = 1 if strict_port or start_port == 0 else 20
    last_err: OSError | None = None
    for offset in range(max_attempts):
        port = start_port + offset
        if port > 65535:
            break
        try:
            httpd = server_cls((host, port), handler)
            actual_port = int(httpd.server_address[1])
            return httpd, actual_port
        except OSError as exc:
            last_err = exc
    raise RuntimeError(f"Unable to bind {host}:{start_port} ({last_err})")


def main(argv: list[str] | None = None) -> int:
    mimetypes.init()
    parser = argparse.ArgumentParser(
        description="Launch Brookesia UI Studio locally (offline, Python 3 stdlib only)."
    )
    parser.add_argument("-p", "--port", type=int, default=DEFAULT_PORT, help="Local port (default: 5178)")
    parser.add_argument("--strict-port", action="store_true", help="Fail instead of incrementing port if busy")
    parser.add_argument("--host", default=DEFAULT_HOST, help="Bind host (default: 127.0.0.1)")
    parser.add_argument("-d", "--dir", default=None, help="Path to UI Studio dist/ directory")
    parser.add_argument("--no-open", action="store_true", help="Do not open browser automatically")
    args = parser.parse_args(argv)

    host = str(args.host or "").strip()
    if not host:
        print("[brookesia-ui-studio] Error: --host must not be empty", file=sys.stderr)
        return 1
    if args.port < 0 or args.port > 65535:
        print(f"[brookesia-ui-studio] Error: invalid port {args.port} (expected 0..65535)", file=sys.stderr)
        return 1

    dist_dir = resolve_dist_dir(args.dir)
    if not dist_dir.is_dir():
        print(f"[brookesia-ui-studio] Error: dist directory not found: {dist_dir}", file=sys.stderr)
        return 1
    real_dist = dist_dir.resolve()
    missing = [rel for rel in REQUIRED_ASSETS if not (real_dist / rel).is_file()]
    if missing:
        print(
            f"[brookesia-ui-studio] Error: build at {real_dist} is incomplete (missing: {', '.join(missing)})",
            file=sys.stderr,
        )
        return 1

    try:
        httpd, actual_port = bind_server(host, args.port, args.strict_port, real_dist)
    except RuntimeError as exc:
        print(f"[brookesia-ui-studio] Error: {exc}", file=sys.stderr)
        return 1

    url = _format_http_url(host, actual_port)
    print("")
    print("  Brookesia UI Studio (Local Offline Mode)")
    print(f"  URL:   {url}")
    print(f"  Files: {real_dist}")
    print("  Press Ctrl+C to stop.")
    print("")

    if not args.no_open:
        threading.Timer(0.35, lambda: webbrowser.open(url)).start()

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[brookesia-ui-studio] Stopped.")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
