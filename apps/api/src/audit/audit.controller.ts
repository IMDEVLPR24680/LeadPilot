import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { auditQuerySchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { RequirePermissions } from '../rbac/decorators';
import { ZodPipe } from '../common/zod/zod.pipe';
import { ApiZodQuery } from '../common/zod/zod-swagger';
import { AuditService } from './audit.service';

@ApiTags('audit')
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions('audit:read')
  @ApiZodQuery(auditQuerySchema)
  list(@Query(new ZodPipe(auditQuerySchema)) query: z.infer<typeof auditQuerySchema>) {
    return this.audit.list(query);
  }
}
