"""A fake LeadPilot API (internal endpoints) and agents service, for integration tests."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

INDUSTRIES = [
    {
        "slug": "textile",
        "name": "Textile",
        "keywords": ["textile", "fabric", "garment", "apparel", "yarn", "denim", "knitwear", "weaving"],
    },
    {
        "slug": "medical",
        "name": "Medical",
        "keywords": ["hospital", "clinic", "pharma", "medical", "diagnostic", "surgical"],
    },
    {"slug": "it", "name": "IT", "keywords": ["software", "cloud", "saas"]},
    {"slug": "retail", "name": "Retail", "keywords": ["retail", "store", "shop", "mart"]},
]


class FakeApi:
    def __init__(self, job: dict[str, Any], token: str) -> None:
        self.job = job
        self.token = token
        self.ingested: list[dict[str, Any]] = []
        self.patches: list[dict[str, Any]] = []
        self.blocked: list[dict[str, Any]] = []
        self.classify_calls: list[dict[str, Any]] = []
        self.known_places: set[str] = set()
        self.server: ThreadingHTTPServer | None = None

    def start(self) -> int:
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def _body(self) -> Any:
                n = int(self.headers.get("Content-Length", "0"))
                return json.loads(self.rfile.read(n) or b"null")

            def _reply(self, status: int, body: Any) -> None:
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _authorised(self) -> bool:
                if self.headers.get("X-Service-Token") != fake.token:
                    self._reply(401, {"code": "SERVICE_TOKEN_INVALID"})
                    return False
                return True

            def do_GET(self) -> None:
                if not self._authorised():
                    return
                if self.path == f"/internal/jobs/{fake.job['id']}":
                    self._reply(200, fake.job)
                elif self.path == "/internal/industries":
                    self._reply(200, INDUSTRIES)
                else:
                    self._reply(404, {})

            def do_PATCH(self) -> None:
                if not self._authorised():
                    return
                body = self._body()
                fake.patches.append(body)
                if fake.job["status"] != "cancelled" and body.get("status"):
                    fake.job["status"] = body["status"]
                self._reply(200, {"status": fake.job["status"]})

            def do_POST(self) -> None:
                if not self._authorised():
                    return
                body = self._body()
                if self.path == "/internal/ingest":
                    fake.ingested.extend(body["listings"])
                    review = sum(1 for item in body["listings"] if item["industryConfidence"] < 0.5)
                    self._reply(
                        200,
                        {
                            "created": len(body["listings"]),
                            "updated": 0,
                            "unchanged": 0,
                            "review": review,
                            "rejected": [],
                        },
                    )
                elif self.path == "/internal/places/known":
                    self._reply(200, {"known": [p for p in body["placeIds"] if p in fake.known_places]})
                elif self.path.startswith("/internal/sources/"):
                    fake.blocked.append(body)
                    self.send_response(204)
                    self.end_headers()
                elif self.path == "/classify":
                    fake.classify_calls.append(body)
                    self._reply(200, {"category": "Other", "confidence": 0.3, "reason": "mock"})
                else:
                    self._reply(404, {})

            def log_message(self, format: str, *args: object) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return int(self.server.server_address[1])

    def stop(self) -> None:
        if self.server:
            self.server.shutdown()
