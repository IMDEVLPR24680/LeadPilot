import { Inject, Injectable } from '@nestjs/common';
import type { AppSettings } from '@prisma/client';
import type { AppSettingsItem } from '@leadpilot/shared';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';

/** Platform-wide settings (row 1): business time zone and the automation kill switch. */
@Injectable()
export class AppSettingsService {
  constructor(@Inject(PRISMA) private readonly prisma: AppPrismaClient) {}

  async get(): Promise<AppSettings> {
    return (await this.prisma.appSettings.findUnique({ where: { id: 1 } })) ?? this.prisma.appSettings.create({ data: { id: 1 } });
  }

  async item(): Promise<AppSettingsItem> {
    const s = await this.get();
    return { timeZone: s.timeZone, automationPaused: s.automationPaused };
  }

  async update(input: AppSettingsItem): Promise<AppSettingsItem> {
    await this.get();
    await this.prisma.appSettings.update({ where: { id: 1 }, data: input });
    return this.item();
  }
}

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
