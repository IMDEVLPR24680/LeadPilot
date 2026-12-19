import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { crmAssignSchema, crmConnectorSchema, crmListQuerySchema, crmNoteSchema, crmUpdateSchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { ApiZodBody, ApiZodQuery } from '../common/zod/zod-swagger';
import { ZodPipe } from '../common/zod/zod.pipe';
import { CurrentUser, RequirePermissions, type AuthUser } from '../rbac/decorators';
import { CrmService } from './crm.service';

type Z<T extends z.ZodType> = z.infer<T>;
const uuid = new ParseUUIDPipe();

@ApiTags('crm')
@Controller('crm')
export class CrmController {
  constructor(private readonly svc: CrmService) {}

  @Get('leads')
  @RequirePermissions('crm:read')
  @ApiZodQuery(crmListQuerySchema)
  list(@CurrentUser() user: AuthUser, @Query(new ZodPipe(crmListQuerySchema)) q: Z<typeof crmListQuerySchema>) {
    return this.svc.list(user, q);
  }

  @Get('assignees')
  @RequirePermissions('crm:assign')
  assignees() {
    return this.svc.assignees();
  }

  @Get('connector')
  @RequirePermissions('crm:assign')
  connector() {
    return this.svc.connectorSettings();
  }

  @Put('connector')
  @RequirePermissions('crm:assign')
  @ApiZodBody(crmConnectorSchema)
  setConnector(@Body(new ZodPipe(crmConnectorSchema)) body: Z<typeof crmConnectorSchema>) {
    return this.svc.setConnector(body);
  }

  @Post('connector/verify')
  @HttpCode(200)
  @RequirePermissions('crm:assign')
  verify() {
    return this.svc.verifyConnector();
  }

  @Get('leads/:id')
  @RequirePermissions('crm:read')
  get(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.get(user, id);
  }

  @Patch('leads/:id')
  @RequirePermissions('crm:update')
  @ApiZodBody(crmUpdateSchema)
  stage(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(crmUpdateSchema)) body: Z<typeof crmUpdateSchema>) {
    return this.svc.setStage(user, id, body.stage);
  }

  @Post('leads/:id/notes')
  @RequirePermissions('crm:update')
  @ApiZodBody(crmNoteSchema)
  note(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(crmNoteSchema)) body: Z<typeof crmNoteSchema>) {
    return this.svc.addNote(user, id, body.body);
  }

  @Post('leads/:id/assign')
  @HttpCode(200)
  @RequirePermissions('crm:assign')
  @ApiZodBody(crmAssignSchema)
  assign(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string, @Body(new ZodPipe(crmAssignSchema)) body: Z<typeof crmAssignSchema>) {
    return this.svc.assign(user, id, body.userId);
  }

  @Post('leads/:id/push')
  @HttpCode(200)
  @RequirePermissions('crm:assign')
  push(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string) {
    return this.svc.pushNow(user, id);
  }
}
