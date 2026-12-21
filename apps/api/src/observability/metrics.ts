import { createServer, type Server } from 'node:http';
import { Queue } from 'bullmq';
import type { PrismaClient } from '@prisma/client';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import { bullConnection } from '../messaging/send.queue';

/**
 * Prometheus metrics (P6 plan §4). Every process serves its own on METRICS_PORT, inside
 * the network only. HTTP timings come from the API; queue and business gauges from the
 * worker (one place, so instances don't report the same numbers twice).
 */
export const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: 'lp_' });

export const httpDuration = new Histogram({
  name: 'lp_http_request_duration_seconds',
  help: 'API request time by route and status',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.025, 0.05, 0.1, 0.2, 0.4, 0.8, 1.5, 3, 6],
  registers: [registry],
});

/** Messages handed to the email or WhatsApp provider (mock included). Compared with the database's sent count, it shows duplicate sends. */
export const providerSends = new Counter({
  name: 'lp_provider_sends_total',
  help: 'Messages accepted by the email or WhatsApp provider',
  labelNames: ['channel'] as const,
  registers: [registry],
});

const QUEUES = ['send', 'cro', 'automation', 'provider-events'] as const;

/** Queue depth and age, and the numbers the alerts in docs/monitoring.md watch. */
/** Returns a function that closes the queue connections it opened. */
export function registerWorkerGauges(db: PrismaClient): () => Promise<void> {
  const connection = bullConnection();
  const queues = QUEUES.map((name) => new Queue(name, { connection }));
  new Gauge({
    name: 'lp_queue_jobs',
    help: 'Jobs in each BullMQ queue by state',
    labelNames: ['queue', 'state'] as const,
    registers: [registry],
    async collect() {
      for (const q of queues) {
        const counts = await q.getJobCounts('waiting', 'active', 'delayed', 'failed');
        for (const [state, n] of Object.entries(counts)) this.set({ queue: q.name, state }, n);
      }
    },
  });
  new Gauge({
    name: 'lp_queue_oldest_waiting_seconds',
    help: 'Age of the oldest waiting job in each queue',
    labelNames: ['queue'] as const,
    registers: [registry],
    async collect() {
      for (const q of queues) {
        const [job] = await q.getJobs(['waiting'], 0, 0, true);
        this.set({ queue: q.name }, job ? (Date.now() - job.timestamp) / 1000 : 0);
      }
    },
  });
  const dbGauge = (name: string, help: string, read: () => Promise<number>) =>
    new Gauge({ name, help, registers: [registry], async collect() { this.set(await read()); } });
  dbGauge('lp_campaigns_auto_paused', 'Campaigns paused by the bounce/complaint/quality guard', () =>
    db.campaign.count({ where: { status: 'paused', pausedReason: { not: null } } }),
  );
  dbGauge('lp_wa_numbers_not_green', 'WhatsApp numbers whose quality rating is YELLOW or RED, or that are flagged', () =>
    db.waNumber.count({ where: { OR: [{ qualityRating: { in: ['YELLOW', 'RED'] } }, { status: 'flagged' }] } }),
  );
  dbGauge('lp_automation_dead_runs', 'Automation runs that ran out of retries and are not dismissed', () =>
    db.automationRun.count({ where: { status: 'dead' } }),
  );
  dbGauge('lp_cro_cost_today_usd', 'Model cost of the CRO agent since midnight UTC', async () => {
    const since = new Date(new Date().toISOString().slice(0, 10));
    const agg = await db.qualification.aggregate({ where: { qualifiedAt: { gte: since } }, _sum: { costUsd: true } });
    return Number(agg._sum.costUsd ?? 0);
  });
  dbGauge('lp_cro_daily_budget_usd', 'The CRO agent\'s daily model budget (CRO settings)', async () => {
    const row = await db.croSettings.findFirst({ select: { dailyBudgetUsd: true } });
    return Number(row?.dailyBudgetUsd ?? 5);
  });
  dbGauge('lp_extraction_jobs_failed_24h', 'Extraction jobs that failed in the last 24 hours', () =>
    db.extractionJob.count({ where: { status: 'failed', finishedAt: { gte: new Date(Date.now() - 86_400_000) } } }),
  );
  return async () => {
    for (const name of ['lp_queue_jobs', 'lp_queue_oldest_waiting_seconds', 'lp_campaigns_auto_paused', 'lp_wa_numbers_not_green', 'lp_automation_dead_runs', 'lp_cro_cost_today_usd', 'lp_cro_daily_budget_usd', 'lp_extraction_jobs_failed_24h']) {
      registry.removeSingleMetric(name);
    }
    await Promise.all(queues.map((q) => q.close()));
    // Queue.close() leaves a connection it was given open.
    await connection.quit();
  };
}

export function startMetricsServer(port: number): Server | undefined {
  if (!port) return undefined;
  const server = createServer((req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    registry
      .metrics()
      .then((body) => res.writeHead(200, { 'Content-Type': registry.contentType }).end(body))
      .catch((err: Error) => res.writeHead(500).end(err.message));
  });
  server.listen(port, '0.0.0.0');
  return server;
}
