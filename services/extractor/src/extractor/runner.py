"""Runs one extraction job end to end. Started by the Celery worker as

    python -m extractor.runner <job-id>

in its own process, because Twisted's reactor (under Scrapy) can't restart.
Jobs are resumable: the cursor lists every company already handled, so a
retried job skips them. They're idempotent too: the API de-duplicates.
"""

from __future__ import annotations

import logging
import sys
from collections.abc import Callable

from extractor.clients import AgentsClient, ApiClient, JobCancelledError
from extractor.connectors import (
    Discovery,
    FixturePlacesDiscovery,
    JobQuery,
    PlacesDiscovery,
    SourceBlockedError,
)
from extractor.job import JobContext
from extractor.normalise import normalise_domain
from extractor.settings import Settings, get_settings

log = logging.getLogger("extractor.runner")

# Social and link-in-bio pages aren't the company's own site, and their terms forbid crawling.
NOT_OWN_SITE = {
    "facebook.com",
    "instagram.com",
    "linkedin.com",
    "twitter.com",
    "x.com",
    "youtube.com",
    "tiktok.com",
    "wa.me",
    "whatsapp.com",
    "linktr.ee",
    "google.com",
    "goo.gl",
    "business.site",
}


def _default_crawl(ctx: JobContext) -> None:
    from extractor.crawl import run_crawl  # imported here: pulls in Scrapy and Twisted

    run_crawl(ctx)


def run_job(
    job_id: str,
    *,
    settings: Settings | None = None,
    api: ApiClient | None = None,
    agents: AgentsClient | None = None,
    discovery: Discovery | None = None,
    crawl: Callable[[JobContext], None] = _default_crawl,
) -> str:
    """Returns the job's final status."""
    settings = settings or get_settings()
    api = api or ApiClient(settings)
    job = api.get_job(job_id)
    if job["status"] not in ("queued", "running"):
        log.info("Job %s is %s; nothing to do", job_id, job["status"])
        return str(job["status"])
    source = job["source"]
    if source["status"] == "blocked":
        api.update_job(job_id, status="failed", error="The source is blocked")
        return "failed"
    if api.update_job(job_id, status="running") == "cancelled":
        return "cancelled"

    ctx = JobContext(
        job_id=job_id,
        source_id=source["id"],
        query=JobQuery.from_api(job["query"]),
        settings=settings,
        api=api,
        agents=agents if agents is not None else AgentsClient(settings),
    )
    ctx.done = set((job.get("cursor") or {}).get("done", []))
    ctx.stats.update({k: int(v) for k, v in (job.get("stats") or {}).items() if isinstance(v, int)})

    try:
        ctx.industries = api.industries()
        connector = source["connector"]
        if connector == "places_discovery":
            plan_places(
                ctx,
                discovery
                or (FixturePlacesDiscovery(settings) if settings.fixture_mode else PlacesDiscovery(settings)),
            )
        elif connector == "directory_crawler":
            ctx.directory = source.get("config") or {}
        else:
            raise RuntimeError(f"The {connector} connector can't run extraction jobs")
        api.update_job(job_id, stats=ctx.stats_dict(), cursor=ctx.cursor())

        if ctx.targets or ctx.directory:
            crawl(ctx)

        if ctx.blocked:
            reason, url = ctx.blocked
            raise SourceBlockedError(reason, url)
        if ctx.cancelled:
            return "cancelled"
        api.update_job(job_id, status="succeeded", stats=ctx.stats_dict(), cursor=None)
        return "succeeded"
    except JobCancelledError:
        return "cancelled"
    except SourceBlockedError as err:
        log.warning("Source %s blocked: %s", ctx.source_id, err.reason)
        api.source_blocked(ctx.source_id, err.reason, err.url)
        api.update_job(job_id, status="failed", error=f"Source blocked: {err.reason}", stats=ctx.stats_dict())
        return "failed"
    except Exception as err:
        log.exception("Job %s failed", job_id)
        api.update_job(job_id, status="failed", error=str(err)[:2000], stats=ctx.stats_dict())
        return "failed"


def plan_places(ctx: JobContext, discovery: Discovery) -> None:
    """Discovery → the websites to visit, skipping places seen recently or without their own site."""
    found = discovery.discover(ctx.query)
    ctx.stats["discovered"] = len(found)
    fresh = [t for t in found if t.key not in ctx.done]
    known = ctx.api.known_places(
        [t.place_id for t in fresh if t.place_id], ctx.settings.known_place_max_age_days
    )
    seen_domains: set[str] = set()
    for t in fresh:
        if t.place_id in known:
            ctx.bump("skippedKnown")
            ctx.done.add(t.key)
            continue
        domain = normalise_domain(t.website)
        if not t.website or not domain or domain in NOT_OWN_SITE:
            ctx.bump("noWebsite")
            ctx.done.add(t.key)
            continue
        if domain in seen_domains:  # two places, one website: crawl it once
            ctx.bump("duplicates")
            ctx.done.add(t.key)
            continue
        seen_domains.add(domain)
        ctx.targets.append(t)


def main(argv: list[str]) -> int:
    settings = get_settings()
    logging.basicConfig(
        level=settings.log_level.upper(),
        format='{"time":"%(asctime)s","level":"%(levelname)s","logger":"%(name)s","msg":%(message)r}',
    )
    if len(argv) != 2:
        print("usage: python -m extractor.runner <job-id>", file=sys.stderr)
        return 2
    status = run_job(argv[1], settings=settings)
    log.info("Job %s finished: %s", argv[1], status)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
