import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  audiencePreviewSchema,
  campaignCreateSchema,
  campaignListQuerySchema,
  campaignUpdateSchema,
  consentRulesSchema,
  contactCreateSchema,
  contactUpdateSchema,
  conversationListQuerySchema,
  conversationReplySchema,
  optOutKeywordsSchema,
  recipientListQuerySchema,
  sendingDomainCreateSchema,
  sendingDomainUpdateSchema,
  sendingSettingsSchema,
  suppressionCreateSchema,
  suppressionListQuerySchema,
  templateCreateSchema,
  templateListQuerySchema,
  templatePreviewSchema,
  templateUpdateSchema,
  waNumberCreateSchema,
  waNumberUpdateSchema,
} from '@leadpilot/shared';
import type { z } from 'zod';
import { ApiZodBody, ApiZodQuery } from '../common/zod/zod-swagger';
import { ZodPipe } from '../common/zod/zod.pipe';
import { CurrentUser, RequirePermissions, type AuthUser } from '../rbac/decorators';
import { CampaignsService } from './campaigns.service';
import { ChannelsService } from './channels.service';
import { ContactsService } from './contacts.service';
import { ConversationsService } from './conversations.service';
import { SuppressionService } from './suppression.service';
import { TemplatesService } from './templates.service';

type Z<T extends z.ZodType> = z.infer<T>;
const uuid = new ParseUUIDPipe();

@ApiTags('templates')
@Controller('templates')
export class TemplatesController {
  constructor(private readonly svc: TemplatesService) {}

  @Get()
  @RequirePermissions('templates:read')
  @ApiZodQuery(templateListQuerySchema)
  list(@Query(new ZodPipe(templateListQuerySchema)) q: Z<typeof templateListQuerySchema>) {
    return this.svc.list(q);
  }

  @Post()
  @RequirePermissions('templates:manage')
  @ApiZodBody(templateCreateSchema)
  create(@Body(new ZodPipe(templateCreateSchema)) body: Z<typeof templateCreateSchema>) {
    return this.svc.create(body);
  }

  /** Pulls approval status for every WhatsApp template from Meta. */
  @Post('sync')
  @HttpCode(200)
  @RequirePermissions('templates:manage')
  sync() {
    return this.svc.sync();
  }

  @Get(':id')
  @RequirePermissions('templates:read')
  async get(@Param('id', uuid) id: string) {
    return this.svc.item(await this.svc.get(id));
  }

  @Patch(':id')
  @RequirePermissions('templates:manage')
  @ApiZodBody(templateUpdateSchema)
  update(@Param('id', uuid) id: string, @Body(new ZodPipe(templateUpdateSchema)) body: Z<typeof templateUpdateSchema>) {
    return this.svc.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('templates:manage')
  async remove(@Param('id', uuid) id: string) {
    await this.svc.remove(id);
  }

  @Post(':id/preview')
  @HttpCode(200)
  @RequirePermissions('templates:read')
  @ApiZodBody(templatePreviewSchema)
  preview(@Param('id', uuid) id: string, @Body(new ZodPipe(templatePreviewSchema)) body: Z<typeof templatePreviewSchema>) {
    return this.svc.preview(id, body.companyId);
  }

  /** Sends a WhatsApp template to Meta for approval. */
  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermissions('templates:manage')
  submit(@Param('id', uuid) id: string) {
    return this.svc.submit(id);
  }
}

@ApiTags('campaigns')
@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly svc: CampaignsService) {}

  @Get()
  @RequirePermissions('campaigns:read')
  @ApiZodQuery(campaignListQuerySchema)
  list(@Query(new ZodPipe(campaignListQuerySchema)) q: Z<typeof campaignListQuerySchema>) {
    return this.svc.list(q);
  }

  @Post()
  @RequirePermissions('campaigns:manage')
  @ApiZodBody(campaignCreateSchema)
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(campaignCreateSchema)) body: Z<typeof campaignCreateSchema>) {
    return this.svc.create(user, body);
  }

  @Post('audience-preview')
  @HttpCode(200)
  @RequirePermissions('campaigns:manage')
  @ApiZodBody(audiencePreviewSchema)
  preview(@Body(new ZodPipe(audiencePreviewSchema)) body: Z<typeof audiencePreviewSchema>) {
    return this.svc.preview(body);
  }

  @Get(':id')
  @RequirePermissions('campaigns:read')
  get(@Param('id', uuid) id: string) {
    return this.svc.get(id);
  }

  @Patch(':id')
  @RequirePermissions('campaigns:manage')
  @ApiZodBody(campaignUpdateSchema)
  update(@Param('id', uuid) id: string, @Body(new ZodPipe(campaignUpdateSchema)) body: Z<typeof campaignUpdateSchema>) {
    return this.svc.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('campaigns:manage')
  async remove(@Param('id', uuid) id: string) {
    await this.svc.remove(id);
  }

  @Get(':id/recipients')
  @RequirePermissions('campaigns:read')
  @ApiZodQuery(recipientListQuerySchema)
  recipients(@Param('id', uuid) id: string, @Query(new ZodPipe(recipientListQuerySchema)) q: Z<typeof recipientListQuerySchema>) {
    return this.svc.recipients(id, q);
  }

  @Post(':id/launch')
  @HttpCode(200)
  @RequirePermissions('campaigns:launch')
  launch(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.launch(user, id);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @RequirePermissions('campaigns:launch')
  pause(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.pause(user, id);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermissions('campaigns:launch')
  resume(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.resume(user, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions('campaigns:launch')
  cancel(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.cancel(user, id);
  }
}

@ApiTags('conversations')
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly svc: ConversationsService) {}

  @Get()
  @RequirePermissions('conversations:read')
  @ApiZodQuery(conversationListQuerySchema)
  list(@CurrentUser() user: AuthUser, @Query(new ZodPipe(conversationListQuerySchema)) q: Z<typeof conversationListQuerySchema>) {
    return this.svc.list(user, q);
  }

  @Get(':id')
  @RequirePermissions('conversations:read')
  get(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.detail(user, id);
  }

  @Post(':id/reply')
  @HttpCode(200)
  @RequirePermissions('conversations:reply')
  @ApiZodBody(conversationReplySchema)
  reply(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(conversationReplySchema)) body: Z<typeof conversationReplySchema>) {
    return this.svc.reply(user, id, body);
  }
}

@ApiTags('suppression')
@Controller('suppression')
export class SuppressionController {
  constructor(private readonly svc: SuppressionService) {}

  @Get()
  @RequirePermissions('suppression:read')
  @ApiZodQuery(suppressionListQuerySchema)
  list(@Query(new ZodPipe(suppressionListQuerySchema)) q: Z<typeof suppressionListQuerySchema>) {
    return this.svc.list(q);
  }

  @Post()
  @RequirePermissions('suppression:manage')
  @ApiZodBody(suppressionCreateSchema)
  add(@Body(new ZodPipe(suppressionCreateSchema)) body: Z<typeof suppressionCreateSchema>) {
    return this.svc.add(body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('suppression:manage')
  async remove(@Param('id', uuid) id: string) {
    await this.svc.remove(id);
  }
}

/** Sending identity, domains, WhatsApp numbers, consent rules and opt-out keywords. */
@ApiTags('channels')
@Controller('channels')
export class ChannelsController {
  constructor(private readonly svc: ChannelsService) {}

  @Get('settings')
  @RequirePermissions('campaigns:read')
  settings() {
    return this.svc.settingsItem();
  }

  @Put('settings')
  @RequirePermissions('channels:manage')
  @ApiZodBody(sendingSettingsSchema)
  updateSettings(@Body(new ZodPipe(sendingSettingsSchema)) body: Z<typeof sendingSettingsSchema>) {
    return this.svc.updateSettings(body);
  }

  @Get('domains')
  @RequirePermissions('campaigns:read')
  domains() {
    return this.svc.domains();
  }

  @Post('domains')
  @RequirePermissions('channels:manage')
  @ApiZodBody(sendingDomainCreateSchema)
  createDomain(@Body(new ZodPipe(sendingDomainCreateSchema)) body: Z<typeof sendingDomainCreateSchema>) {
    return this.svc.createDomain(body);
  }

  @Patch('domains/:id')
  @RequirePermissions('channels:manage')
  @ApiZodBody(sendingDomainUpdateSchema)
  updateDomain(@Param('id', uuid) id: string, @Body(new ZodPipe(sendingDomainUpdateSchema)) body: Z<typeof sendingDomainUpdateSchema>) {
    return this.svc.updateDomain(id, body);
  }

  /** Looks up SPF and DMARC in DNS and DKIM at the provider. */
  @Post('domains/:id/check')
  @HttpCode(200)
  @RequirePermissions('channels:manage')
  checkDomain(@Param('id', uuid) id: string) {
    return this.svc.checkDomain(id);
  }

  @Get('whatsapp-numbers')
  @RequirePermissions('campaigns:read')
  numbers() {
    return this.svc.numbers();
  }

  @Post('whatsapp-numbers')
  @RequirePermissions('channels:manage')
  @ApiZodBody(waNumberCreateSchema)
  createNumber(@Body(new ZodPipe(waNumberCreateSchema)) body: Z<typeof waNumberCreateSchema>) {
    return this.svc.createNumber(body);
  }

  @Patch('whatsapp-numbers/:id')
  @RequirePermissions('channels:manage')
  @ApiZodBody(waNumberUpdateSchema)
  updateNumber(@Param('id', uuid) id: string, @Body(new ZodPipe(waNumberUpdateSchema)) body: Z<typeof waNumberUpdateSchema>) {
    return this.svc.updateNumber(id, body);
  }

  @Get('consent-rules')
  @RequirePermissions('campaigns:read')
  consentRules() {
    return this.svc.consentRules();
  }

  @Put('consent-rules')
  @RequirePermissions('channels:manage')
  @ApiZodBody(consentRulesSchema)
  setConsentRules(@Body(new ZodPipe(consentRulesSchema)) body: Z<typeof consentRulesSchema>) {
    return this.svc.setConsentRules(body.rules);
  }

  @Get('opt-out-keywords')
  @RequirePermissions('campaigns:read')
  keywords() {
    return this.svc.optOutKeywords();
  }

  @Put('opt-out-keywords')
  @RequirePermissions('channels:manage')
  @ApiZodBody(optOutKeywordsSchema)
  setKeywords(@Body(new ZodPipe(optOutKeywordsSchema)) body: Z<typeof optOutKeywordsSchema>) {
    return this.svc.setOptOutKeywords(body.keywords);
  }
}

@ApiTags('leads')
@Controller()
export class ContactsController {
  constructor(private readonly svc: ContactsService) {}

  @Post('leads/:id/contacts')
  @RequirePermissions('leads:update')
  @ApiZodBody(contactCreateSchema)
  create(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(contactCreateSchema)) body: Z<typeof contactCreateSchema>) {
    return this.svc.create(user, id, body);
  }

  @Patch('contacts/:id')
  @RequirePermissions('leads:update')
  @ApiZodBody(contactUpdateSchema)
  update(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(contactUpdateSchema)) body: Z<typeof contactUpdateSchema>) {
    return this.svc.update(user, id, body);
  }

  @Delete('contacts/:id')
  @RequirePermissions('leads:update')
  remove(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.remove(user, id);
  }
}
