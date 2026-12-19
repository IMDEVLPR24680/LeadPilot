'use client';

import * as React from 'react';
import Link from 'next/link';
import { Bell } from 'lucide-react';
import type { NotificationItem } from '@leadpilot/shared';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

const POLL_MS = 60_000;

/** Unread count in the sidebar; opens a short list. Read state is per user. */
export function NotificationBell({ className }: { className?: string }) {
  const [open, setOpen] = React.useState(false);
  const [data, setData] = React.useState<{ items: NotificationItem[]; unread: number } | null>(null);
  const ref = React.useRef<HTMLDivElement>(null);

  const load = React.useCallback(() => {
    api<{ items: NotificationItem[]; unread: number }>('/notifications')
      .then(setData)
      .catch(() => undefined);
  }, []);

  React.useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  async function markAll() {
    await api('/notifications/all/read', { method: 'POST' }).catch(() => undefined);
    load();
  }

  const unread = data?.unread ?? 0;
  return (
    <div ref={ref} className={cn('relative', className)}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="relative rounded-md p-1.5 text-sidebar-muted hover:bg-sidebar-accent hover:text-white"
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
      >
        <Bell className="size-4" />
        {unread ? (
          <span className="absolute -right-0.5 -top-0.5 flex size-4 items-center justify-center rounded-full bg-destructive text-[10px] font-semibold text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="absolute left-0 top-9 z-50 w-80 rounded-lg border bg-card text-foreground shadow-lg" role="region" aria-label="Notifications">
          <div className="flex items-center justify-between border-b px-3 py-2">
            <span className="text-sm font-medium">Notifications</span>
            {unread ? (
              <button className="text-xs text-primary hover:underline" onClick={markAll}>
                Mark all read
              </button>
            ) : null}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {data?.items.length ? (
              data.items.map((n) => (
                <li key={n.id} className={cn('border-b px-3 py-2 last:border-0', !n.readAt && 'bg-primary/5')}>
                  {n.link ? (
                    <Link href={n.link} className="text-sm font-medium hover:underline" onClick={() => setOpen(false)}>
                      {n.title}
                    </Link>
                  ) : (
                    <div className="text-sm font-medium">{n.title}</div>
                  )}
                  {n.body ? <p className="mt-0.5 text-xs text-muted-foreground">{n.body}</p> : null}
                  <time className="mt-0.5 block text-[11px] text-muted-foreground" dateTime={n.createdAt}>
                    {new Date(n.createdAt).toLocaleString()}
                  </time>
                </li>
              ))
            ) : (
              <li className="px-3 py-6 text-center text-sm text-muted-foreground">Nothing new.</li>
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
