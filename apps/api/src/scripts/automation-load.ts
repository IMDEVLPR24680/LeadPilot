/**
 * Automation load test (P6, docs/load-test-results.md). Against the load database only:
 *
 *   LOAD_DATA=yes pnpm exec dotenv -e <load env> -- tsx src/scripts/automation-load.ts
 *
 * 1. A "no reply for 3 days" rule over the generated conversations: times one full
 *    sweep (target: 100k conversations in under 60 s).
 * 2. A time rule (every minute) for leads tagged `load-tagged`: times how long one
 *    fire takes to reach every matching lead, tick by tick as the scheduler would.
 *
 * Both rules are dry-run (they log what they would do and change nothing) and are switched
 * off at the end; their queued jobs are removed so the worker doesn't work through them.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';

async function main(): Promise<void> {
  if (process.env.LOAD_DATA !== 'yes') throw new Error('Set LOAD_DATA=yes: this writes rules and runs to the database');
  if (process.env.NODE_ENV === 'production' || process.env.DEPLOY_ENV === 'production') throw new Error('Refusing to run in production');
  // This process only calls the feeders below; the worker process executes runs.
  process.env.RUN_WORKERS = 'false';
  const { AppModule } = await import('../app.module');
  const { AutomationEngine } = await import('../automation/engine.service');
  const { AutomationQueue } = await import('../automation/automation.queue');
  const { BASE_PRISMA } = await import('../prisma/prisma.module');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const engine = app.get(AutomationEngine);
  const prisma = app.get<import('@prisma/client').PrismaClient>(BASE_PRISMA);
  const out = (s: string) => process.stdout.write(`${new Date().toISOString()} ${s}\n`);
  const run = Date.now().toString(36);
  const report: Record<string, unknown> = { run };

  const common = { conditionsJson: { match: 'all', conditions: [] }, active: true, dryRun: true };
  const tagAction = [{ type: 'tag', add: ['load-fired'], remove: [] }];

  // 1. No-reply sweep
  const sweepRule = await prisma.automationRule.create({
    data: { ...common, name: `[load] ${run} no reply`, triggerType: 'event', triggerConfig: { event: 'lead.no_response', days: 3 }, actionsJson: tagAction },
  });
  let t0 = Date.now();
  const swept = await engine.sweepNoResponse(new Date(), 30 * 60_000);
  report.sweep = { runsCreated: swept, ms: Date.now() - t0 };
  out(`sweep: ${swept} runs in ${Date.now() - t0} ms`);
  t0 = Date.now();
  const again = await engine.sweepNoResponse(new Date(), 30 * 60_000);
  report.sweepRepeat = { runsCreated: again, ms: Date.now() - t0 };
  out(`repeat sweep (all handled): ${again} runs in ${Date.now() - t0} ms`);
  await prisma.automationRule.update({ where: { id: sweepRule.id }, data: { active: false } });

  // 2. Time rule over tagged leads, fired as the scheduler would (one tick a minute, 45 s each).
  const matching = await prisma.company.count({ where: { tags: { hasSome: ['load-tagged'] }, status: { not: 'do_not_contact' } } });
  const timeRule = await prisma.automationRule.create({
    data: {
      ...common,
      name: `[load] ${run} time rule`,
      triggerType: 'time',
      triggerConfig: { cron: '* * * * *' },
      conditionsJson: { match: 'all', conditions: [{ field: 'tags', op: 'is', value: 'load-tagged' }] },
      actionsJson: tagAction,
      // So the tick that has just passed counts as new.
      updatedAt: new Date(Date.now() - 120_000),
    },
  });
  t0 = Date.now();
  let created = 0;
  let ticks = 0;
  for (;;) {
    ticks++;
    created += await engine.tickTimeRules(new Date());
    const r = await prisma.automationRule.findUniqueOrThrow({ where: { id: timeRule.id }, select: { pendingTick: true } });
    out(`tick ${ticks}: ${created} of ${matching} leads reached`);
    if (!r.pendingTick || ticks >= 60) break;
  }
  const ms = Date.now() - t0;
  report.timeRule = { matching, runsCreated: created, ticks, ms, leadsPerSecond: Math.round((created / ms) * 1000) };
  await prisma.automationRule.update({ where: { id: timeRule.id }, data: { active: false } });

  // The worker would otherwise work through these dry-run jobs for a long time.
  await app.get(AutomationQueue).queue.drain(true);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  await app.close();
}

main().catch((err: Error) => {
  process.stderr.write(`${err.stack ?? err.message}\n`);
  process.exit(1);
});
