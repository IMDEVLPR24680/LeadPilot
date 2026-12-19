import { Module } from '@nestjs/common';
import { CrmModule } from '../crm/crm.module';
import { MessagingModule } from '../messaging/messaging.module';
import { AgentClient } from './agent-client';
import { ConversationAiService } from './conversation-ai.service';
import { ConversationAiController, CroController } from './cro.controller';
import { CroRunnerService } from './cro-runner.service';
import { CroService } from './cro.service';

/** Phase 4: the CRO agent (settings, knowledge base, the worker that answers) and human takeover. */
@Module({
  imports: [MessagingModule, CrmModule],
  controllers: [CroController, ConversationAiController],
  providers: [AgentClient, CroService, CroRunnerService, ConversationAiService],
  exports: [CroRunnerService],
})
export class CroModule {}
