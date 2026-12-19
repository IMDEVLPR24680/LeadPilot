import { Module } from '@nestjs/common';
import { ExtractionController } from './extraction.controller';
import { ExtractorClient } from './extractor.client';
import { IngestService } from './ingest.service';
import { InternalController } from './internal.controller';
import { JobsService } from './jobs.service';
import { SchedulerService } from './scheduler.service';
import { SourcesService } from './sources.service';

@Module({
  controllers: [ExtractionController, InternalController],
  providers: [ExtractorClient, SourcesService, JobsService, IngestService, SchedulerService],
  exports: [SchedulerService],
})
export class ExtractionModule {}
