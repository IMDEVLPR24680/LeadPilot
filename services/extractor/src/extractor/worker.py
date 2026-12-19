"""Celery worker: one task per extraction job, each run in its own process.

celery -A extractor.worker worker --loglevel=INFO --concurrency=2
"""

from __future__ import annotations

import logging
import subprocess
import sys

import redis
from celery import Celery

from extractor.settings import get_settings

log = logging.getLogger(__name__)
settings = get_settings()

app = Celery("extractor", broker=settings.redis_url)
app.conf.update(
    task_default_queue="extraction",
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    broker_connection_retry_on_startup=True,
    broker_connection_timeout=3,
    task_publish_retry_policy={"max_retries": 2, "interval_start": 0.2, "interval_step": 0.5},
)

JOB_TIMEOUT_SECONDS = 3 * 3600


@app.task(name="extractor.run_job")
def run_job(job_id: str) -> int:
    # A job is dispatched again if it stays queued; the lock stops two copies running at once.
    lock = redis.Redis.from_url(settings.redis_url).lock(
        f"lock:extraction-job:{job_id}", timeout=JOB_TIMEOUT_SECONDS
    )
    if not lock.acquire(blocking=False):
        log.info("Job %s is already running elsewhere", job_id)
        return 0
    try:
        result = subprocess.run(  # noqa: S603 (fixed argv: our own module and a UUID)
            [sys.executable, "-m", "extractor.runner", job_id], check=False, timeout=JOB_TIMEOUT_SECONDS
        )
        return result.returncode
    finally:
        try:
            lock.release()
        except redis.exceptions.LockError:
            pass
