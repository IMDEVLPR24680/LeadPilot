import { Module } from '@nestjs/common';
import { AutomationModule } from '../automation/automation.module';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';

/** Phase 5: dashboard metrics (live totals, cached daily series). */
@Module({
  imports: [AutomationModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService],
})
export class AnalyticsModule {}
