import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { createUserSchema, listUsersQuerySchema, resetPasswordSchema, updateUserSchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { ZodPipe } from '../common/zod/zod.pipe';
import { ApiZodBody, ApiZodQuery } from '../common/zod/zod-swagger';
import { AuthUser, CurrentUser, RequirePermissions } from '../rbac/decorators';
import { UsersService } from './users.service';

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermissions('users:read')
  @ApiZodQuery(listUsersQuerySchema)
  list(@Query(new ZodPipe(listUsersQuerySchema)) q: z.infer<typeof listUsersQuerySchema>) {
    return this.users.list(q);
  }

  @Post()
  @RequirePermissions('users:create')
  @ApiZodBody(createUserSchema)
  create(@CurrentUser() actor: AuthUser, @Body(new ZodPipe(createUserSchema)) body: z.infer<typeof createUserSchema>) {
    return this.users.create(actor, body);
  }

  @Get(':id')
  @RequirePermissions('users:read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.get(id);
  }

  @Patch(':id')
  @RequirePermissions('users:update')
  @ApiZodBody(updateUserSchema)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(updateUserSchema)) body: z.infer<typeof updateUserSchema>,
  ) {
    return this.users.update(actor, id, body);
  }

  @Post(':id/disable')
  @HttpCode(200)
  @RequirePermissions('users:update')
  disable(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.users.setStatus(actor, id, 'disabled');
  }

  @Post(':id/enable')
  @HttpCode(200)
  @RequirePermissions('users:update')
  enable(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.users.setStatus(actor, id, 'active');
  }

  @Post(':id/reset-password')
  @HttpCode(204)
  @RequirePermissions('users:update')
  @ApiZodBody(resetPasswordSchema)
  async resetPassword(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(resetPasswordSchema)) body: z.infer<typeof resetPasswordSchema>,
  ) {
    await this.users.resetPassword(actor, id, body.temporaryPassword);
  }

  @Post(':id/reset-2fa')
  @HttpCode(204)
  @RequirePermissions('security:manage')
  async reset2fa(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.users.reset2fa(actor, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('users:delete')
  async remove(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.users.remove(actor, id);
  }
}
