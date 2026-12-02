#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0
#
# Static server for the P3 preview site with the cross-origin isolation headers
# the pthread-based WASM kernel requires (SharedArrayBuffer availability).
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


def main():
    directory = sys.argv[1] if len(sys.argv) > 1 else "."
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8080

    class IsolatedHandler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=directory, **kwargs)

        def end_headers(self):
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", port), IsolatedHandler)
    print(f"serving {directory} on http://127.0.0.1:{port} (COOP/COEP enabled)")
    server.serve_forever()


if __name__ == "__main__":
    main()
