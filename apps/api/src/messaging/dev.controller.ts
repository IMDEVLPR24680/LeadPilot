import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'node:crypto';
import { simulateEmailSchema, simulateWhatsappSchema, type SimulateWhatsapp } from '@leadpilot/shared';
import type { z } from 'zod';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { ZodPipe } from '../common/zod/zod.pipe';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { RequirePermissions } from '../rbac/decorators';
import { EventsService } from './events.service';
import { MockEmailProvider, type EmailEvent } from './providers/email.provider';
import { MockWhatsappProvider } from './providers/whatsapp.provider';
import { maskEmail, maskPhone } from './tracking';

const id = (p: string) => `${p}-${randomBytes(8).toString('hex')}`;

/**
 * Stand-ins for provider webhooks, so the whole flow can be tried locally without SES or
 * Meta. They go through the same event pipeline as real webhooks. Not loaded in production.
 */
@ApiTags('dev')
@RequirePermissions('channels:manage')
@Controller('dev')
export class DevController {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly events: EventsService,
  ) {}

  @Post('simulate/email')
  @HttpCode(200)
  @ApiZodBody(simulateEmailSchema)
  async email(@Body(new ZodPipe(simulateEmailSchema)) body: z.infer<typeof simulateEmailSchema>) {
    const r = await this.prisma.campaignRecipient.findUnique({ where: { trackingToken: body.trackingToken }, select: { providerMsgId: true, campaign: { select: { name: true } } } });
    if (!r) throw new NotFoundException({ code: 'RECIPIENT_NOT_FOUND', message: 'No recipient with that tracking token' });
    const event: EmailEvent = {
      eventId: id('sim'),
      type: body.type,
      occurredAt: new Date(),
      trackingToken: body.trackingToken,
      providerMsgId: r.providerMsgId ?? undefined,
      ...(body.type === 'bounce' ? { permanent: true, detail: 'Simulated hard bounce' } : {}),
      ...(body.type === 'reply' ? { reply: { from: 'simulated@example.invalid', subject: `Re: ${r.campaign.name}`, text: body.text ?? 'Thanks, tell me more.' } } : {}),
    };
    return this.events.ingestEmail('simulator', [event]);
  }

  @Post('simulate/whatsapp')
  @HttpCode(200)
  @ApiZodBody(simulateWhatsappSchema)
  async whatsapp(@Body(new ZodPipe(simulateWhatsappSchema)) body: SimulateWhatsapp) {
    const now = new Date();
    switch (body.type) {
      case 'message':
        return this.events.ingestWhatsapp('simulator', [
          { kind: 'message', eventId: id('wamid.sim'), providerMsgId: id('wamid.sim'), from: body.from, profileName: body.profileName, text: body.text, occurredAt: now },
        ]);
      case 'status':
        return this.events.ingestWhatsapp('simulator', [
          { kind: 'status', eventId: id('status'), providerMsgId: body.providerMsgId, status: body.status, errorCode: body.errorCode, occurredAt: now },
        ]);
      case 'quality': {
        const number = await this.prisma.waNumber.findUnique({ where: { phoneNumberId: body.phoneNumberId } });
        if (!number) throw new NotFoundException({ code: 'WA_NUMBER_NOT_FOUND', message: 'No number with that id' });
        MockWhatsappProvider.quality = body.rating;
        await this.events.qualityChange(number.displayNumber, 'POLL', body.rating);
        return { stored: 1, duplicates: 0 };
      }
    }
  }

  /** What the mock adapters "sent" in this process (addresses masked). With SMTP, see Mailpit instead. */
  @Get('outbox')
  outbox() {
    return {
      email: MockEmailProvider.outbox.slice(-50).reverse().map((m) => ({
        providerMsgId: m.providerMsgId,
        to: maskEmail(m.to),
        subject: m.subject,
        text: m.text,
        headers: m.headers ?? {},
        trackingToken: m.tags?.lp_token ?? null,
      })),
      whatsapp: MockWhatsappProvider.outbox.slice(-50).reverse().map((m) => ({
        providerMsgId: m.providerMsgId,
        kind: m.kind,
        to: maskPhone(m.to),
        ...(m.kind === 'template' ? { templateName: m.templateName, params: m.params } : { text: m.text }),
      })),
    };
  }
}
