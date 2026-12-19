import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { createRoleSchema, setRolePermissionsSchema, updateRoleSchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { ZodPipe } from '../common/zod/zod.pipe';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { AuthUser, CurrentUser, RequirePermissions } from '../rbac/decorators';
import { RolesService } from './roles.service';

@ApiTags('roles')
@Controller()
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('roles')
  @RequirePermissions('roles:read')
  list() {
    return this.roles.list();
  }

  @Get('roles/matrix')
  @RequirePermissions('roles:read')
  matrix() {
    return this.roles.matrix();
  }

  @Get('permissions')
  @RequirePermissions('roles:read')
  permissions() {
    return this.roles.permissions();
  }

  @Post('roles')
  @RequirePermissions('roles:manage')
  @ApiZodBody(createRoleSchema)
  create(@Body(new ZodPipe(createRoleSchema)) body: z.infer<typeof createRoleSchema>) {
    return this.roles.create(body);
  }

  @Patch('roles/:id')
  @RequirePermissions('roles:manage')
  @ApiZodBody(updateRoleSchema)
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateRoleSchema)) body: z.infer<typeof updateRoleSchema>) {
    return this.roles.update(id, body);
  }

  @Delete('roles/:id')
  @HttpCode(204)
  @RequirePermissions('roles:manage')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.roles.remove(id);
  }

  @Put('roles/:id/permissions')
  @RequirePermissions('roles:manage')
  @ApiZodBody(setRolePermissionsSchema)
  setPermissions(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(setRolePermissionsSchema)) body: z.infer<typeof setRolePermissionsSchema>,
  ) {
    return this.roles.setPermissions(actor, id, body.permissions);
  }
}
