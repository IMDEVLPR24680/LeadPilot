import { Body, Controller, Delete, Get, Header, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Query, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  bulkLeadsSchema,
  exportLeadsQuerySchema,
  importLeadsSchema,
  listLeadsQuerySchema,
  privacyRequestSchema,
  recategoriseSchema,
  updateLeadSchema,
} from '@leadpilot/shared';
import type { z } from 'zod';
import { ZodPipe } from '../common/zod/zod.pipe';
import { ApiZodBody, ApiZodQuery } from '../common/zod/zod-swagger';
import { CurrentUser, RequirePermissions, type AuthUser } from '../rbac/decorators';
import { LeadImportService } from './lead-import.service';
import { LeadsService } from './leads.service';
import { PrivacyService } from './privacy.service';

const EXPORT_LIMIT = 50_000;

@ApiTags('leads')
@Controller('leads')
export class LeadsController {
  constructor(
    private readonly leads: LeadsService,
    private readonly importer: LeadImportService,
  ) {}

  @Get()
  @RequirePermissions('leads:read')
  @ApiZodQuery(listLeadsQuerySchema)
  list(@CurrentUser() user: AuthUser, @Query(new ZodPipe(listLeadsQuerySchema)) q: z.infer<typeof listLeadsQuerySchema>) {
    return this.leads.list(user, q);
  }

  /** The review queue is the list filtered to status=review, lowest confidence first. */
  @Get('review')
  @RequirePermissions('leads:read')
  @ApiZodQuery(listLeadsQuerySchema)
  review(@CurrentUser() user: AuthUser, @Query(new ZodPipe(listLeadsQuerySchema)) q: z.infer<typeof listLeadsQuerySchema>) {
    return this.leads.list(user, { ...q, status: 'review', sort: 'confidence', order: 'asc' });
  }

  @Get('export')
  @RequirePermissions('leads:export')
  @ApiZodQuery(exportLeadsQuerySchema)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="leads.csv"')
  async export(@CurrentUser() user: AuthUser, @Query(new ZodPipe(exportLeadsQuerySchema)) q: z.infer<typeof exportLeadsQuerySchema>) {
    return new StreamableFile(this.importer.exportCsv(this.leads.exportPages(user, q, EXPORT_LIMIT)));
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermissions('leads:import')
  @ApiZodBody(importLeadsSchema)
  import(@Body(new ZodPipe(importLeadsSchema)) body: z.infer<typeof importLeadsSchema>) {
    return this.importer.import(body);
  }

  @Post('bulk')
  @HttpCode(200)
  @RequirePermissions('leads:update')
  @ApiZodBody(bulkLeadsSchema)
  bulk(@CurrentUser() user: AuthUser, @Body(new ZodPipe(bulkLeadsSchema)) body: z.infer<typeof bulkLeadsSchema>) {
    return this.leads.bulk(user, body);
  }

  @Get(':id')
  @RequirePermissions('leads:read')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.leads.get(user, id);
  }

  @Patch(':id')
  @RequirePermissions('leads:update')
  @ApiZodBody(updateLeadSchema)
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateLeadSchema)) body: z.infer<typeof updateLeadSchema>) {
    return this.leads.update(user, id, body);
  }

  @Post(':id/recategorise')
  @HttpCode(200)
  @RequirePermissions('leads:update')
  @ApiZodBody(recategoriseSchema)
  recategorise(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(recategoriseSchema)) body: z.infer<typeof recategoriseSchema>) {
    return this.leads.recategorise(user, id, body.industryId);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('leads:delete')
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.leads.remove(user, id);
  }
}

@ApiTags('privacy')
@Controller('privacy')
export class PrivacyController {
  constructor(private readonly privacy: PrivacyService) {}

  @Post('export')
  @HttpCode(200)
  @RequirePermissions('privacy:manage')
  @ApiZodBody(privacyRequestSchema)
  export(@Body(new ZodPipe(privacyRequestSchema)) body: z.infer<typeof privacyRequestSchema>) {
    return this.privacy.export(body);
  }

  @Post('erase')
  @HttpCode(200)
  @RequirePermissions('privacy:manage')
  @ApiZodBody(privacyRequestSchema)
  erase(@Body(new ZodPipe(privacyRequestSchema)) body: z.infer<typeof privacyRequestSchema>) {
    return this.privacy.erase(body);
  }
}

@Module({
  controllers: [LeadsController, PrivacyController],
  providers: [LeadsService, LeadImportService, PrivacyService],
  exports: [LeadsService],
})
export class LeadsModule {}
