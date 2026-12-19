"""Serves the fixture company websites, chosen by Host header (dev and CI only).

    python -m extractor.fixtures.server --port 80

In Docker the *.test host names are network aliases of this container. In
pytest it runs on a random port and Scrapy resolves *.test to 127.0.0.1.
"""

from __future__ import annotations

import argparse
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib import resources
from importlib.resources.abc import Traversable

SITES: Traversable = resources.files("extractor.fixtures").joinpath("sites")


def _site_dir(host_header: str) -> Traversable | None:
    host = host_header.split(":")[0].lower().removeprefix("www.")
    candidate = SITES.joinpath(host)
    return candidate if host and candidate.is_dir() else None


class FixtureHandler(BaseHTTPRequestHandler):
    server_version = "LeadPilotFixtures/1"
    port_suffix = ""

    def do_GET(self) -> None:
        site = _site_dir(self.headers.get("Host", ""))
        path = self.path.split("?")[0].split("#")[0].strip("/")
        name = "index.html" if not path else path if "." in path else f"{path}.html"
        if site is None or "/" in name or name.startswith("."):
            self._send(404, "text/plain", "not found")
            return
        file = site.joinpath(name)
        if not file.is_file():
            self._send(404, "text/plain", "not found")
            return
        body = file.read_text(encoding="utf-8").replace("{port}", self.port_suffix)
        self._send(200, "text/plain" if name.endswith(".txt") else "text/html; charset=utf-8", body)

    def _send(self, status: int, content_type: str, body: str) -> None:
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format: str, *args: object) -> None:
        pass


def serve(port: int, public_port: int | None = None) -> ThreadingHTTPServer:
    """Starts the server in a background thread. `public_port` is written into links."""
    handler: type[FixtureHandler] = type("Handler", (FixtureHandler,), {})
    server = ThreadingHTTPServer(("0.0.0.0", port), handler)  # noqa: S104 (fixture server, dev/CI only)
    actual = server.server_address[1]
    handler.port_suffix = f":{public_port or actual}" if (public_port or actual) != 80 else ""
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=80)
    args = parser.parse_args()
    server = serve(args.port)
    print(f"Fixture sites on port {server.server_address[1]}", flush=True)
    threading.Event().wait()


if __name__ == "__main__":
    main()
