import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { analyticsQuerySchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { ZodPipe } from '../common/zod/zod.pipe';
import { RequirePermissions } from '../rbac/decorators';
import { AnalyticsService } from './analytics.service';

type Q = z.infer<typeof analyticsQuerySchema>;

@ApiTags('analytics')
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly svc: AnalyticsService) {}

  @Get('overview')
  @RequirePermissions('analytics:read')
  overview(@Query(new ZodPipe(analyticsQuerySchema)) q: Q) {
    return this.svc.overview(q);
  }

  @Get('series')
  @RequirePermissions('analytics:read')
  series(@Query(new ZodPipe(analyticsQuerySchema)) q: Q) {
    return this.svc.series(q);
  }

  @Post('rebuild')
  @RequirePermissions('analytics:read')
  @HttpCode(204)
  @ApiZodBody(analyticsQuerySchema)
  async rebuild(@Body(new ZodPipe(analyticsQuerySchema)) q: Q) {
    await this.svc.rebuild(q);
  }
}
