import { Body, ConflictException, Controller, Get, Inject, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { industryInputSchema, updateIndustrySchema, type IndustryItem } from '@leadpilot/shared';
import type { z } from 'zod';
import { ZodPipe } from '../common/zod/zod.pipe';
import { ApiZodBody } from '../common/zod/zod-swagger';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { RequirePermissions } from '../rbac/decorators';

export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

@Injectable()
export class IndustriesService {
  constructor(@Inject(PRISMA) private readonly prisma: AppPrismaClient) {}

  async list(includeInactive: boolean): Promise<IndustryItem[]> {
    const rows = await this.prisma.industry.findMany({
      where: includeInactive ? {} : { active: true },
      orderBy: { name: 'asc' },
      include: { _count: { select: { companies: true } } },
    });
    return rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug, keywords: r.keywords, active: r.active, leadCount: r._count.companies }));
  }

  async create(input: z.infer<typeof industryInputSchema>) {
    const slug = slugify(input.name);
    if (!slug) throw new ConflictException({ code: 'INDUSTRY_NAME_INVALID', message: 'Use letters or numbers in the name' });
    const clash = await this.prisma.industry.findFirst({ where: { OR: [{ name: input.name }, { slug }] } });
    if (clash) throw new ConflictException({ code: 'INDUSTRY_EXISTS', message: 'An industry with this name exists' });
    return this.prisma.industry.create({ data: { name: input.name, slug, keywords: input.keywords, active: input.active } });
  }

  async update(id: string, input: z.infer<typeof updateIndustrySchema>) {
    const existing = await this.prisma.industry.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException({ code: 'INDUSTRY_NOT_FOUND', message: 'Industry not found' });
    if (input.name && input.name !== existing.name) {
      const clash = await this.prisma.industry.findFirst({ where: { name: input.name, NOT: { id } } });
      if (clash) throw new ConflictException({ code: 'INDUSTRY_EXISTS', message: 'An industry with this name exists' });
    }
    // The slug stays stable: the extractor and templates refer to it.
    return this.prisma.industry.update({ where: { id }, data: input });
  }
}

@ApiTags('industries')
@Controller('industries')
export class IndustriesController {
  constructor(private readonly industries: IndustriesService) {}

  /** Any signed-in user: pickers and filters need the list. `?all=true` includes inactive ones. */
  @Get()
  list(@Query('all') all?: string) {
    return this.industries.list(all === 'true');
  }

  @Post()
  @RequirePermissions('industries:manage')
  @ApiZodBody(industryInputSchema)
  create(@Body(new ZodPipe(industryInputSchema)) body: z.infer<typeof industryInputSchema>) {
    return this.industries.create(body);
  }

  @Patch(':id')
  @RequirePermissions('industries:manage')
  @ApiZodBody(updateIndustrySchema)
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateIndustrySchema)) body: z.infer<typeof updateIndustrySchema>) {
    return this.industries.update(id, body);
  }
}

@Module({
  controllers: [IndustriesController],
  providers: [IndustriesService],
  exports: [IndustriesService],
})
export class IndustriesModule {}
