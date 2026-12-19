import { Controller, ForbiddenException, Get, HttpCode, Inject, Logger, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { getEnv } from '../config/env';
import { Public } from '../rbac/decorators';
import { EventsService } from './events.service';
import { parseSesNotification } from './providers/email.provider';
import { isAmazonSnsUrl, SNS_VERIFIER, type SnsVerifier } from './providers/sns-verifier';
import { verifyMetaSignature, type WhatsappProvider } from './providers/whatsapp.provider';
import { WHATSAPP_PROVIDER } from './tokens';

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Provider webhooks. Every request is authenticated by the provider's signature before
 * anything is read: SNS message signatures plus a topic allow-list for SES, and
 * X-Hub-Signature-256 over the raw body for Meta.
 */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly events: EventsService,
    @Inject(SNS_VERIFIER) private readonly sns: SnsVerifier,
    @Inject(WHATSAPP_PROVIDER) private readonly whatsapp: WhatsappProvider,
  ) {}

  /** SES events and inbound mail, delivered by SNS (Content-Type text/plain). */
  @Post('ses')
  @HttpCode(200)
  async ses(@Req() req: RawBodyRequest<Request>): Promise<{ ok: true }> {
    let body: unknown;
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    } catch {
      throw new ForbiddenException({ code: 'WEBHOOK_INVALID', message: 'Invalid notification' });
    }
    const message = await this.sns.verify(body);
    if (!message) throw new ForbiddenException({ code: 'WEBHOOK_SIGNATURE', message: 'Invalid signature' });
    // Only our own topics: a valid signature only proves the message came from SNS.
    if (!getEnv().SES_SNS_TOPIC_ARNS.includes(message.TopicArn)) {
      this.logger.warn(`SNS message from a topic that isn't allowed: ${message.TopicArn}`);
      throw new ForbiddenException({ code: 'WEBHOOK_TOPIC', message: 'Topic not allowed' });
    }
    if (message.Type === 'SubscriptionConfirmation') {
      if (message.SubscribeURL && isAmazonSnsUrl(message.SubscribeURL)) {
        const res = await fetch(message.SubscribeURL, { signal: AbortSignal.timeout(10_000) });
        this.logger.log(`Confirmed SNS subscription to ${message.TopicArn}: ${res.status}`);
      }
      return { ok: true };
    }
    if (message.Type !== 'Notification') return { ok: true };
    let notification: unknown;
    try {
      notification = JSON.parse(message.Message);
    } catch {
      return { ok: true };
    }
    const events = await parseSesNotification(notification);
    if (events.length) await this.events.ingestEmail('ses', events);
    return { ok: true };
  }

  /** Meta's subscription check. */
  @Get('whatsapp')
  verify(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string, @Query('hub.challenge') challenge: string, @Res() res: Response): void {
    if (mode === 'subscribe' && typeof token === 'string' && safeEqual(token, getEnv().META_VERIFY_TOKEN)) {
      res.status(200).type('text/plain').send(String(challenge ?? ''));
      return;
    }
    res.status(403).type('text/plain').send('Forbidden');
  }

  @Post('whatsapp')
  @HttpCode(200)
  async meta(@Req() req: RawBodyRequest<Request>): Promise<{ ok: true }> {
    if (!verifyMetaSignature(req.rawBody, req.header('x-hub-signature-256'), getEnv().META_APP_SECRET)) {
      throw new ForbiddenException({ code: 'WEBHOOK_SIGNATURE', message: 'Invalid signature' });
    }
    const events = this.whatsapp.handleWebhook(req.body);
    if (events.length) await this.events.ingestWhatsapp('meta', events);
    return { ok: true };
  }
}
