import { Inject, Injectable, Logger } from '@nestjs/common';
import type { NotificationItem, PermissionKey } from '@leadpilot/shared';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';

export interface NewNotification {
  type: string;
  title: string;
  body?: string;
  link?: string;
}

/** Dashboard bell. One row per recipient, so read state is per user. */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(@Inject(PRISMA) private readonly prisma: AppPrismaClient) {}

  /** Notifies every active user whose role holds `permission`. Never throws. */
  async notifyPermission(permission: PermissionKey, n: NewNotification): Promise<number> {
    try {
      const users = await this.prisma.user.findMany({
        where: {
          status: 'active',
          deletedAt: null,
          role: { permissions: { some: { permission: { key: permission } } } },
        },
        select: { id: true },
      });
      if (!users.length) return 0;
      await this.prisma.notification.createMany({
        data: users.map((u) => ({ userId: u.id, type: n.type, title: n.title, body: n.body ?? null, link: n.link ?? null })),
      });
      return users.length;
    } catch (err) {
      this.logger.error({ err, type: n.type }, 'Failed to create notifications');
      return 0;
    }
  }

  async list(userId: string, unreadOnly: boolean): Promise<{ items: NotificationItem[]; unread: number }> {
    const [rows, unread] = await Promise.all([
      this.prisma.notification.findMany({
        where: { userId, ...(unreadOnly ? { readAt: null } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    return {
      unread,
      items: rows.map((r) => ({
        id: r.id,
        type: r.type,
        title: r.title,
        body: r.body,
        link: r.link,
        readAt: r.readAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async markRead(userId: string, id: string | 'all'): Promise<void> {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(id === 'all' ? {} : { id }) },
      data: { readAt: new Date() },
    });
  }
}
