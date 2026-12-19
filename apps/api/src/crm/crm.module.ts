import { Module } from '@nestjs/common';
import { MessagingModule } from '../messaging/messaging.module';
import { CrmController } from './crm.controller';
import { CrmPushService } from './crm-push.service';
import { CrmService } from './crm.service';
import { HandoverService } from './handover.service';

/** Phase 4: qualified leads, assignment and the external CRM connector. */
@Module({
  imports: [MessagingModule],
  controllers: [CrmController],
  providers: [CrmService, CrmPushService, HandoverService],
  exports: [HandoverService, CrmPushService],
})
export class CrmModule {}
