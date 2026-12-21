-- After webhooks.js: what the API stored for one run. Run with
--   psql -v run=<WEBHOOK_RUN> -f tests/load/check-webhooks.sql
-- Expect: stored = k6 "iterations" (each retry is a duplicate and adds nothing), unprocessed = 0
-- once the worker has caught up, errors = 0.
SELECT count(*)                                   AS stored,
       count(DISTINCT provider_msg_id)            AS distinct_messages,
       count(*) FILTER (WHERE processed_at IS NULL) AS unprocessed,
       count(*) FILTER (WHERE error IS NOT NULL)  AS errors,
       max(processed_at) - min(created_at)        AS processing_span
FROM provider_events
WHERE provider = 'meta' AND provider_msg_id LIKE 'wamid.load-' || :'run' || '-%';
