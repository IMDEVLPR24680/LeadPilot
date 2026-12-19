import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ingestBatchSchema, jobProgressSchema, knownPlacesSchema, sourceBlockedSchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { ZodPipe } from '../common/zod/zod.pipe';
import { InternalOnly } from '../internal/service-token.guard';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { IngestService } from './ingest.service';
import { JobsService } from './jobs.service';
import { SourcesService } from './sources.service';

const DAY = 86_400_000;

/** Extractor → API. Mounted at /internal (outside /api/v1); service token required. */
@InternalOnly()
@Controller('internal')
export class InternalController {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly jobs: JobsService,
    private readonly sources: SourcesService,
    private readonly ingestService: IngestService,
  ) {}

  @Get('jobs/:id')
  job(@Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.forWorker(id);
  }

  @Patch('jobs/:id')
  progress(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(jobProgressSchema)) body: z.infer<typeof jobProgressSchema>) {
    return this.jobs.progress(id, body);
  }

  @Post('ingest')
  @HttpCode(200)
  ingest(@Body(new ZodPipe(ingestBatchSchema)) body: z.infer<typeof ingestBatchSchema>) {
    return this.ingestService.ingest(body);
  }

  @Post('sources/:id/blocked')
  @HttpCode(204)
  async blocked(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(sourceBlockedSchema)) body: z.infer<typeof sourceBlockedSchema>) {
    await this.sources.markBlocked(id, body.reason, body.url);
  }

  /** Place IDs refreshed recently enough to skip (incremental runs). */
  @Post('places/known')
  @HttpCode(200)
  async knownPlaces(@Body(new ZodPipe(knownPlacesSchema)) body: z.infer<typeof knownPlacesSchema>) {
    if (!body.placeIds.length) return { known: [] };
    const since = new Date(Date.now() - body.maxAgeDays * DAY);
    const rows = await this.prisma.company.findMany({
      where: { placeId: { in: body.placeIds }, lastSeenAt: { gte: since } },
      select: { placeId: true },
    });
    return { known: rows.map((r) => r.placeId) };
  }

  /** Categories and keywords for the extractor's rule-based classifier. */
  @Get('industries')
  industries() {
    return this.prisma.industry.findMany({
      where: { active: true },
      orderBy: { name: 'asc' },
      select: { slug: true, name: true, keywords: true },
    });
  }
}
