import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { croSettingsSchema, croTestSchema, draftSendSchema, knowledgeItemSchema, knowledgeUpdateSchema } from '@leadpilot/shared';
import { z } from 'zod';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { ZodPipe } from '../common/zod/zod.pipe';
import { CurrentUser, RequirePermissions, type AuthUser } from '../rbac/decorators';
import { ConversationAiService } from './conversation-ai.service';
import { CroService } from './cro.service';

type Z<T extends z.ZodType> = z.infer<T>;
const uuid = new ParseUUIDPipe();
const approveSchema = z.object({ approved: z.boolean() });

@ApiTags('cro')
@Controller('cro')
export class CroController {
  constructor(private readonly svc: CroService) {}

  @Get('settings')
  @RequirePermissions('cro:manage')
  settings() {
    return this.svc.settingsItem();
  }

  @Put('settings')
  @RequirePermissions('cro:manage')
  @ApiZodBody(croSettingsSchema)
  update(@Body(new ZodPipe(croSettingsSchema)) body: Z<typeof croSettingsSchema>) {
    return this.svc.updateSettings(body);
  }

  @Get('knowledge')
  @RequirePermissions('cro:manage')
  knowledge() {
    return this.svc.knowledge();
  }

  @Post('knowledge')
  @RequirePermissions('cro:manage')
  @ApiZodBody(knowledgeItemSchema)
  create(@Body(new ZodPipe(knowledgeItemSchema)) body: Z<typeof knowledgeItemSchema>) {
    return this.svc.createKnowledge(body);
  }

  @Patch('knowledge/:id')
  @RequirePermissions('cro:manage')
  @ApiZodBody(knowledgeUpdateSchema)
  patch(@Param('id', uuid) id: string, @Body(new ZodPipe(knowledgeUpdateSchema)) body: Z<typeof knowledgeUpdateSchema>) {
    return this.svc.updateKnowledge(id, body);
  }

  /** Only approved items reach the agent; the approver is recorded (and audited). */
  @Post('knowledge/:id/approve')
  @HttpCode(200)
  @RequirePermissions('cro:manage')
  @ApiZodBody(approveSchema)
  approve(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(approveSchema)) body: Z<typeof approveSchema>) {
    return this.svc.approveKnowledge(user, id, body.approved);
  }

  @Delete('knowledge/:id')
  @HttpCode(204)
  @RequirePermissions('cro:manage')
  async remove(@Param('id', uuid) id: string) {
    await this.svc.removeKnowledge(id);
  }

  /** Talk to the agent as a fake prospect. Nothing is stored or sent. */
  @Post('test')
  @HttpCode(200)
  @RequirePermissions('cro:manage')
  @ApiZodBody(croTestSchema)
  test(@Body(new ZodPipe(croTestSchema)) body: Z<typeof croTestSchema>) {
    return this.svc.test(body);
  }
}

@ApiTags('conversations')
@Controller('conversations')
export class ConversationAiController {
  constructor(private readonly svc: ConversationAiService) {}

  @Post(':id/takeover')
  @HttpCode(200)
  @RequirePermissions('conversations:takeover')
  takeover(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.takeover(user, id);
  }

  @Post(':id/handback')
  @HttpCode(200)
  @RequirePermissions('conversations:takeover')
  handback(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.handback(user, id);
  }

  @Post(':id/draft/send')
  @HttpCode(200)
  @RequirePermissions('conversations:reply')
  @ApiZodBody(draftSendSchema)
  sendDraft(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(draftSendSchema)) body: Z<typeof draftSendSchema>) {
    return this.svc.sendDraft(user, id, body.text);
  }

  @Post(':id/draft/discard')
  @HttpCode(200)
  @RequirePermissions('conversations:reply')
  discardDraft(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.discardDraft(user, id);
  }
}
