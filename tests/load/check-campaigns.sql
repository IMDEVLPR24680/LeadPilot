-- After bulk-campaign.mjs: queue lag and duplicate sends for one run. Run with
--   psql -v run=<CAMPAIGN_RUN> -f tests/load/check-campaigns.sql
-- Targets: lag p95 < 60 s; duplicate_provider_ids = 0; "sent" equals the growth of the worker's
-- lp_provider_sends_total{channel="email"} counter over the run (one provider call per send).
WITH r AS (
  SELECT r.*, c.name
  FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
  WHERE c.name LIKE '[load] ' || :'run' || ' %'
)
SELECT count(*)                                                                 AS recipients,
       count(*) FILTER (WHERE status = 'pending')                               AS pending,
       count(sent_at)                                                           AS sent,
       count(*) FILTER (WHERE status = 'failed')                                AS failed,
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM sent_at - queued_at))::numeric, 2)  AS lag_p50_s,
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM sent_at - queued_at))::numeric, 2) AS lag_p95_s,
       round(max(extract(epoch FROM sent_at - queued_at))::numeric, 2)          AS lag_max_s,
       count(provider_msg_id) - count(DISTINCT provider_msg_id)                 AS duplicate_provider_ids,
       min(sent_at)                                                             AS first_send,
       max(sent_at)                                                             AS last_send
FROM r;

-- Per campaign: each should send close to its 60/min throttle.
SELECT name, count(sent_at) AS sent,
       round(count(sent_at) / greatest(extract(epoch FROM max(sent_at) - min(sent_at)) / 60, 1)::numeric, 1) AS per_minute
FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
WHERE c.name LIKE '[load] ' || :'run' || ' %'
GROUP BY name ORDER BY name;
