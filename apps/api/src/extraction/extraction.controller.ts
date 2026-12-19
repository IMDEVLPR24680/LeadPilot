import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { createJobSchema, JOB_STATUSES, sourceInputSchema, updateSourceSchema } from '@leadpilot/shared';
import { z } from 'zod';
import { ZodPipe } from '../common/zod/zod.pipe';
import { ApiZodBody, ApiZodQuery } from '../common/zod/zod-swagger';
import { CurrentUser, RequirePermissions, type AuthUser } from '../rbac/decorators';
import { JobsService } from './jobs.service';
import { SourcesService } from './sources.service';

const listJobsQuerySchema = z.object({
  sourceId: z.uuid().optional(),
  status: z.enum(JOB_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@ApiTags('sources')
@Controller()
export class ExtractionController {
  constructor(
    private readonly sources: SourcesService,
    private readonly jobs: JobsService,
  ) {}

  @Get('sources')
  @RequirePermissions('sources:read')
  listSources() {
    return this.sources.list();
  }

  @Post('sources')
  @RequirePermissions('sources:manage')
  @ApiZodBody(sourceInputSchema)
  createSource(@Body(new ZodPipe(sourceInputSchema)) body: z.infer<typeof sourceInputSchema>) {
    return this.sources.create(body);
  }

  @Patch('sources/:id')
  @RequirePermissions('sources:manage')
  @ApiZodBody(updateSourceSchema)
  updateSource(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateSourceSchema)) body: z.infer<typeof updateSourceSchema>) {
    return this.sources.update(id, body);
  }

  /** After an admin has dealt with the cause (e.g. switched to a licensed provider). Leaves the source paused. */
  @Post('sources/:id/unblock')
  @RequirePermissions('sources:manage')
  unblock(@Param('id', ParseUUIDPipe) id: string) {
    return this.sources.unblock(id);
  }

  @Get('extraction-jobs')
  @RequirePermissions('sources:read')
  @ApiZodQuery(listJobsQuerySchema)
  listJobs(@Query(new ZodPipe(listJobsQuerySchema)) q: z.infer<typeof listJobsQuerySchema>) {
    return this.jobs.list(q);
  }

  @Get('extraction-jobs/:id')
  @RequirePermissions('sources:read')
  getJob(@Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.get(id);
  }

  @Post('extraction-jobs')
  @RequirePermissions('sources:manage')
  @ApiZodBody(createJobSchema)
  createJob(@Body(new ZodPipe(createJobSchema)) body: z.infer<typeof createJobSchema>, @CurrentUser() user: AuthUser) {
    return this.jobs.create(body.sourceId, body.query, user.id);
  }

  @Post('extraction-jobs/:id/cancel')
  @RequirePermissions('sources:manage')
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.cancel(id);
  }

  @Post('extraction-jobs/:id/retry')
  @RequirePermissions('sources:manage')
  retry(@Param('id', ParseUUIDPipe) id: string) {
    return this.jobs.retry(id);
  }
}
