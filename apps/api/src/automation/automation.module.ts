import { Module } from '@nestjs/common';
import { MessagingModule } from '../messaging/messaging.module';
import { AutomationActions } from './actions.service';
import { AppSettingsService } from './app-settings.service';
import { AutomationController } from './automation.controller';
import { AutomationQueue } from './automation.queue';
import { AutomationService } from './automation.service';
import { AutomationEngine } from './engine.service';

/** Phase 5: the rule engine (event and time triggers, actions, dead letters) and its console API. */
@Module({
  imports: [MessagingModule],
  controllers: [AutomationController],
  providers: [AppSettingsService, AutomationQueue, AutomationActions, AutomationEngine, AutomationService],
  exports: [AppSettingsService, AutomationEngine],
})
export class AutomationModule {}
