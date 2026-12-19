import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createGroupSchema, updateGroupSchema } from '@leadpilot/shared';
import type { z } from 'zod';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';

const include = {
  industry: { select: { id: true, name: true } },
  members: { select: { user: { select: { id: true, name: true, email: true } } } },
} as const;

@Injectable()
export class GroupsService {
  constructor(@Inject(PRISMA) private readonly prisma: AppPrismaClient) {}

  async list() {
    const groups = await this.prisma.group.findMany({ orderBy: { name: 'asc' }, include });
    return groups.map((g) => ({
      id: g.id,
      name: g.name,
      description: g.description,
      industry: g.industry,
      members: g.members.map((m) => m.user),
    }));
  }

  async get(id: string) {
    const g = await this.prisma.group.findUnique({ where: { id }, include });
    if (!g) throw new NotFoundException({ code: 'GROUP_NOT_FOUND', message: 'Group not found' });
    return { id: g.id, name: g.name, description: g.description, industry: g.industry, members: g.members.map((m) => m.user) };
  }

  async create(input: z.infer<typeof createGroupSchema>) {
    await this.assertNameFree(input.name);
    return this.prisma.group.create({
      data: { name: input.name, description: input.description, industryId: input.industryId ?? null },
    });
  }

  async update(id: string, input: z.infer<typeof updateGroupSchema>) {
    await this.get(id);
    if (input.name) await this.assertNameFree(input.name, id);
    return this.prisma.group.update({ where: { id }, data: input });
  }

  async remove(id: string) {
    await this.get(id);
    await this.prisma.group.delete({ where: { id } });
  }

  async setMembers(id: string, userIds: string[]) {
    await this.get(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.userGroup.deleteMany({ where: { groupId: id } });
      if (userIds.length) await tx.userGroup.createMany({ data: [...new Set(userIds)].map((userId) => ({ userId, groupId: id })) });
    });
    return this.get(id);
  }

  async industries() {
    return this.prisma.industry.findMany({ where: { active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true } });
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const existing = await this.prisma.group.findUnique({ where: { name } });
    if (existing && existing.id !== exceptId) throw new ConflictException({ code: 'GROUP_EXISTS', message: 'A group with this name exists' });
  }
}
