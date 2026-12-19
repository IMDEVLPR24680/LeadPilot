import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { appSettingsSchema, automationRuleSchema, automationRuleUpdateSchema, automationRunQuerySchema } from '@leadpilot/shared';
import { z } from 'zod';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { ZodPipe } from '../common/zod/zod.pipe';
import { CurrentUser, RequirePermissions, type AuthUser } from '../rbac/decorators';
import { AutomationService } from './automation.service';

type Z<T extends z.ZodType> = z.infer<T>;
const uuid = new ParseUUIDPipe();
const activeSchema = z.object({ active: z.boolean() });

@ApiTags('automation')
@Controller('automation')
export class AutomationController {
  constructor(private readonly svc: AutomationService) {}

  @Get('rules')
  @RequirePermissions('automation:read')
  list() {
    return this.svc.list();
  }

  @Get('rules/:id')
  @RequirePermissions('automation:read')
  get(@Param('id', uuid) id: string) {
    return this.svc.get(id);
  }

  @Post('rules')
  @RequirePermissions('automation:manage')
  @ApiZodBody(automationRuleSchema)
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(automationRuleSchema)) body: Z<typeof automationRuleSchema>) {
    return this.svc.create(user, body);
  }

  @Patch('rules/:id')
  @RequirePermissions('automation:manage')
  @ApiZodBody(automationRuleUpdateSchema)
  update(@Param('id', uuid) id: string, @Body(new ZodPipe(automationRuleUpdateSchema)) body: Z<typeof automationRuleUpdateSchema>) {
    return this.svc.update(id, body);
  }

  @Put('rules/:id/active')
  @RequirePermissions('automation:manage')
  @ApiZodBody(activeSchema)
  setActive(@Param('id', uuid) id: string, @Body(new ZodPipe(activeSchema)) body: Z<typeof activeSchema>) {
    return this.svc.setActive(id, body.active);
  }

  @Delete('rules/:id')
  @RequirePermissions('automation:manage')
  @HttpCode(204)
  async remove(@Param('id', uuid) id: string) {
    await this.svc.remove(id);
  }

  @Post('preview')
  @RequirePermissions('automation:read')
  @HttpCode(200)
  @ApiZodBody(automationRuleSchema)
  preview(@Body(new ZodPipe(automationRuleSchema)) body: Z<typeof automationRuleSchema>) {
    return this.svc.preview(body);
  }

  @Get('runs')
  @RequirePermissions('automation:read')
  runs(@Query(new ZodPipe(automationRunQuerySchema)) q: Z<typeof automationRunQuerySchema>) {
    return this.svc.runs(q);
  }

  @Post('runs/:id/retry')
  @RequirePermissions('automation:manage')
  @HttpCode(204)
  async retry(@Param('id', uuid) id: string) {
    await this.svc.retry(id);
  }

  @Post('runs/:id/dismiss')
  @RequirePermissions('automation:manage')
  @HttpCode(204)
  async dismiss(@Param('id', uuid) id: string) {
    await this.svc.dismiss(id);
  }

  @Post('process')
  @RequirePermissions('automation:manage')
  @HttpCode(200)
  process() {
    return this.svc.processNow();
  }

  @Get('settings')
  @RequirePermissions('automation:read')
  settings() {
    return this.svc.settingsItem();
  }

  @Put('settings')
  @RequirePermissions('automation:manage')
  @ApiZodBody(appSettingsSchema)
  updateSettings(@Body(new ZodPipe(appSettingsSchema)) body: Z<typeof appSettingsSchema>) {
    return this.svc.updateSettings(body);
  }
}
