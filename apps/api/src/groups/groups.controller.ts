import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { createGroupSchema, setGroupMembersSchema, updateGroupSchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { ZodPipe } from '../common/zod/zod.pipe';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { RequirePermissions } from '../rbac/decorators';
import { GroupsService } from './groups.service';

@ApiTags('groups')
@Controller()
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get('groups')
  @RequirePermissions('groups:read')
  list() {
    return this.groups.list();
  }

  @Get('groups/:id')
  @RequirePermissions('groups:read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.groups.get(id);
  }

  @Post('groups')
  @RequirePermissions('groups:manage')
  @ApiZodBody(createGroupSchema)
  create(@Body(new ZodPipe(createGroupSchema)) body: z.infer<typeof createGroupSchema>) {
    return this.groups.create(body);
  }

  @Patch('groups/:id')
  @RequirePermissions('groups:manage')
  @ApiZodBody(updateGroupSchema)
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateGroupSchema)) body: z.infer<typeof updateGroupSchema>) {
    return this.groups.update(id, body);
  }

  @Delete('groups/:id')
  @HttpCode(204)
  @RequirePermissions('groups:manage')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.groups.remove(id);
  }

  @Put('groups/:id/members')
  @RequirePermissions('groups:manage')
  @ApiZodBody(setGroupMembersSchema)
  setMembers(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(setGroupMembersSchema)) body: z.infer<typeof setGroupMembersSchema>,
  ) {
    return this.groups.setMembers(id, body.userIds);
  }

  /** Lookup for the group form's industry picker. */
  @Get('industries')
  industries() {
    return this.groups.industries();
  }
}
