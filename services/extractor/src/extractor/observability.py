"""Error reporting, metrics and traces (Phase 6). Each part is off unless configured.

- Sentry (SENTRY_DSN): errors only. No request bodies, headers, cookies, query strings,
  user details, stack-frame variables or AI prompts/outputs: lead data never goes there.
- Traces (OTEL_EXPORTER_OTLP_ENDPOINT): FastAPI requests and outgoing httpx calls.
- Prometheus metrics at /metrics: request time by route. Reached only inside the network.
"""

import os
import time
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import FastAPI, Request, Response
from prometheus_client import Histogram, make_asgi_app

REQUEST_SECONDS = Histogram(
    "lp_http_request_duration_seconds",
    "Request time by route and status",
    ["service", "method", "route", "status"],
    buckets=(0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30),
)


def scrub(event: dict[str, Any], _hint: dict[str, Any]) -> dict[str, Any]:
    """Drops anything request- or user-shaped that an integration still attached."""
    for key in ("request", "user", "extra"):
        event.pop(key, None)
    return event


def setup(app: FastAPI, service: str) -> None:
    dsn = os.environ.get("SENTRY_DSN", "")
    if dsn:
        import sentry_sdk

        sentry_sdk.init(
            dsn=dsn,
            environment=os.environ.get("DEPLOY_ENV", "dev"),
            release=os.environ.get("APP_VERSION"),
            traces_sample_rate=0,
            max_request_body_size="never",
            data_collection={
                "user_info": False,
                "cookies": {"mode": "off"},
                "http_headers": {"request": {"mode": "off"}},
                "http_bodies": [],
                "url_query_params": {"mode": "off"},
                "gen_ai": {"inputs": False, "outputs": False},
                "database_query_data": False,
                "stack_frame_variables": False,
            },
            before_send=scrub,  # type: ignore[arg-type]
        )

    if os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
        from opentelemetry import trace
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
        from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
        from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor

        provider = TracerProvider(
            resource=Resource.create(
                {
                    "service.name": os.environ.get("OTEL_SERVICE_NAME", f"leadpilot-{service}"),
                    "deployment.environment.name": os.environ.get("DEPLOY_ENV", "dev"),
                }
            )
        )
        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
        trace.set_tracer_provider(provider)
        FastAPIInstrumentor.instrument_app(app, excluded_urls="health,metrics")
        HTTPXClientInstrumentor().instrument()

    app.mount("/metrics", make_asgi_app())

    @app.middleware("http")
    async def time_requests(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        started = time.perf_counter()
        response = await call_next(request)
        route = getattr(request.scope.get("route"), "path", "unmatched")
        if route != "/metrics":
            REQUEST_SECONDS.labels(service, request.method, route, str(response.status_code)).observe(
                time.perf_counter() - started
            )
        return response
