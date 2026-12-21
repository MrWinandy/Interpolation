"""Static dev server that tells the browser not to cache, so a rebuild shows up on reload.

Usage: python3 scripts/serve.py [port]   (serves the repository root; default port 8000)
"""
import http.server
import os
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
    handler = lambda *args, **kw: NoCacheHandler(*args, directory=root, **kw)
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        print(f"Serving on http://localhost:{port}  (Ctrl+C to stop)")
        server.serve_forever()
