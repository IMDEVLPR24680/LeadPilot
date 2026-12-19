import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type ExtractionJob, type Source } from '@prisma/client';
import { jobQuerySchema, type JobItem, type JobProgress, type JobQuery, type JobStats } from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { ExtractorClient } from './extractor.client';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);
const RUNNABLE_CONNECTORS = new Set(['places_discovery', 'directory_crawler']);

type JobRow = ExtractionJob & { source: Pick<Source, 'name'>; createdBy: { name: string } | null };

@Injectable()
export class JobsService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly extractor: ExtractorClient,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(params: { sourceId?: string; status?: string; limit: number }): Promise<JobItem[]> {
    const rows = await this.prisma.extractionJob.findMany({
      where: {
        ...(params.sourceId ? { sourceId: params.sourceId } : {}),
        ...(params.status ? { status: params.status as ExtractionJob['status'] } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: params.limit,
      include: { source: { select: { name: true } }, createdBy: { select: { name: true } } },
    });
    return rows.map((r) => this.toItem(r));
  }

  async get(id: string): Promise<JobItem> {
    return this.toItem(await this.find(id));
  }

  async create(sourceId: string, query: JobQuery, userId: string | null): Promise<JobItem> {
    const source = await this.prisma.source.findUnique({ where: { id: sourceId } });
    if (!source) throw new NotFoundException({ code: 'SOURCE_NOT_FOUND', message: 'Source not found' });
    if (source.status === 'blocked') {
      throw new ConflictException({ code: 'SOURCE_BLOCKED', message: `This source is blocked: ${source.blockedReason ?? 'see notifications'}` });
    }
    if (!RUNNABLE_CONNECTORS.has(source.connector)) {
      throw new BadRequestException({ code: 'SOURCE_NOT_RUNNABLE', message: 'This source has no connector that can run jobs' });
    }
    const running = await this.prisma.extractionJob.count({ where: { sourceId, status: { in: ['queued', 'running'] } } });
    if (running) throw new ConflictException({ code: 'JOB_ALREADY_RUNNING', message: 'A job for this source is already queued or running' });

    const job = await this.prisma.extractionJob.create({
      data: { sourceId, query: query as Prisma.InputJsonValue, status: 'queued', createdById: userId, statsJson: {} },
      include: { source: { select: { name: true } }, createdBy: { select: { name: true } } },
    });
    await this.prisma.source.update({ where: { id: sourceId }, data: { lastRunAt: new Date() } });
    await this.extractor.dispatch(job.id);
    return this.toItem(job);
  }

  async cancel(id: string): Promise<JobItem> {
    const job = await this.find(id);
    if (TERMINAL.has(job.status)) throw new ConflictException({ code: 'JOB_FINISHED', message: 'This job has already finished' });
    // The worker checks the status between batches and stops (cooperative cancel).
    await this.prisma.extractionJob.update({ where: { id }, data: { status: 'cancelled', finishedAt: new Date() } });
    return this.get(id);
  }

  /** Re-queues a failed or cancelled job. It resumes from its saved cursor. */
  async retry(id: string): Promise<JobItem> {
    const job = await this.find(id);
    if (!['failed', 'cancelled'].includes(job.status)) {
      throw new ConflictException({ code: 'JOB_NOT_RETRYABLE', message: 'Only failed or cancelled jobs can be retried' });
    }
    const source = await this.prisma.source.findUniqueOrThrow({ where: { id: job.sourceId } });
    if (source.status === 'blocked') throw new ConflictException({ code: 'SOURCE_BLOCKED', message: 'This source is blocked' });
    await this.prisma.extractionJob.update({ where: { id }, data: { status: 'queued', error: null, finishedAt: null } });
    await this.extractor.dispatch(id);
    return this.get(id);
  }

  /** Worker → API: status, stats and cursor updates. */
  async progress(id: string, update: JobProgress): Promise<{ status: string }> {
    const job = await this.find(id);
    // A cancel from the console wins over a late update from the worker.
    if (job.status === 'cancelled') return { status: 'cancelled' };
    const next = update.status ?? job.status;
    const data: Prisma.ExtractionJobUpdateInput = {
      status: next,
      ...(update.stats ? { statsJson: { ...((job.statsJson as object) ?? {}), ...update.stats } as Prisma.InputJsonValue } : {}),
      ...(update.cursor !== undefined ? { cursor: (update.cursor ?? Prisma.DbNull) as Prisma.InputJsonValue } : {}),
      ...(update.error !== undefined ? { error: update.error } : {}),
      ...(next === 'running' && !job.startedAt ? { startedAt: new Date() } : {}),
      ...(TERMINAL.has(next) ? { finishedAt: new Date() } : {}),
    };
    await this.prisma.extractionJob.update({ where: { id }, data });
    if (next === 'failed' && job.status !== 'failed') {
      await this.audit.record({ action: 'job.failed', entity: 'ExtractionJob', entityId: id, after: { error: update.error } });
      await this.notifications.notifyPermission('sources:manage', {
        type: 'job_failed',
        title: `Extraction job failed: ${job.source.name}`,
        body: update.error ?? undefined,
        link: '/sources',
      });
    }
    const captcha = Number((update.stats as JobStats | undefined)?.captcha ?? 0);
    if (next === 'succeeded' && job.status !== 'succeeded' && captcha > 0) {
      await this.notifications.notifyPermission('sources:manage', {
        type: 'captcha_sites',
        title: `${captcha} site${captcha === 1 ? '' : 's'} showed a CAPTCHA: ${job.source.name}`,
        body: 'Those companies were skipped; no bypass is attempted. A licensed data provider can fill the gap.',
        link: '/sources',
      });
    }
    return { status: next };
  }

  /** Worker → API: what to run. */
  async forWorker(id: string) {
    const job = await this.prisma.extractionJob.findUnique({
      where: { id },
      include: { source: { select: { id: true, name: true, connector: true, config: true, baseUrl: true, status: true } } },
    });
    if (!job) throw new NotFoundException({ code: 'JOB_NOT_FOUND', message: 'Job not found' });
    return { id: job.id, status: job.status, query: job.query, cursor: job.cursor, stats: job.statsJson ?? {}, source: job.source };
  }

  private async find(id: string): Promise<JobRow> {
    const job = await this.prisma.extractionJob.findUnique({
      where: { id },
      include: { source: { select: { name: true } }, createdBy: { select: { name: true } } },
    });
    if (!job) throw new NotFoundException({ code: 'JOB_NOT_FOUND', message: 'Job not found' });
    return job;
  }

  private toItem(r: JobRow): JobItem {
    const q = jobQuerySchema.safeParse(r.query);
    return {
      id: r.id,
      sourceId: r.sourceId,
      sourceName: r.source.name,
      status: r.status,
      query: q.success ? q.data : { text: String((r.query as { text?: string })?.text ?? ''), maxResults: 20 },
      stats: (r.statsJson as JobStats) ?? {},
      error: r.error,
      createdAt: r.createdAt.toISOString(),
      startedAt: r.startedAt?.toISOString() ?? null,
      finishedAt: r.finishedAt?.toISOString() ?? null,
      createdByName: r.createdBy?.name ?? null,
    };
  }
}
