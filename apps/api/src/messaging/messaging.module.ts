import { Module } from '@nestjs/common';
import { getEnv } from '../config/env';
import { LeadsModule } from '../leads/leads.module';
import { CampaignMetricsService } from './campaign-metrics.service';
import { CampaignsService } from './campaigns.service';
import { ChannelsService } from './channels.service';
import { ComposerService } from './composer.service';
import { ContactsService } from './contacts.service';
import { ConversationsService } from './conversations.service';
import { CroQueue } from './cro.queue';
import { DevController } from './dev.controller';
import { DispatcherService } from './dispatcher.service';
import { EventsQueue } from './events.queue';
import { EventsService } from './events.service';
import {
  CampaignsController,
  ChannelsController,
  ContactsController,
  ConversationsController,
  SuppressionController,
  TemplatesController,
} from './messaging.controllers';
import { createEmailProvider } from './providers/email.provider';
import { SNS_VERIFIER, SnsVerifier } from './providers/sns-verifier';
import { createWhatsappProvider } from './providers/whatsapp.provider';
import { PublicController } from './public.controller';
import { PublicService } from './public.service';
import { SendQueue } from './send.queue';
import { SendService } from './send.service';
import { SuppressionService } from './suppression.service';
import { TemplatesService } from './templates.service';
import { EMAIL_PROVIDER, WHATSAPP_PROVIDER } from './tokens';
import { WebhooksController } from './webhooks.controller';

const env = getEnv();

/** Phase 3: email and WhatsApp sending, tracking, webhooks, suppression and the inbox. */
@Module({
  imports: [LeadsModule],
  controllers: [
    TemplatesController,
    CampaignsController,
    ConversationsController,
    SuppressionController,
    ChannelsController,
    ContactsController,
    PublicController,
    WebhooksController,
    // Simulated provider webhooks: never in production.
    ...(env.NODE_ENV === 'production' ? [] : [DevController]),
  ],
  providers: [
    { provide: EMAIL_PROVIDER, useFactory: () => createEmailProvider(getEnv()) },
    { provide: WHATSAPP_PROVIDER, useFactory: () => createWhatsappProvider(getEnv()) },
    { provide: SNS_VERIFIER, useFactory: () => new SnsVerifier() },
    SendQueue,
    CroQueue,
    EventsQueue,
    SuppressionService,
    ChannelsService,
    ComposerService,
    ConversationsService,
    CampaignMetricsService,
    SendService,
    EventsService,
    DispatcherService,
    TemplatesService,
    CampaignsService,
    ContactsService,
    PublicService,
  ],
  exports: [SuppressionService, ConversationsService, SendQueue, CroQueue, EventsService, ChannelsService, EMAIL_PROVIDER, ComposerService],
})
export class MessagingModule {}
