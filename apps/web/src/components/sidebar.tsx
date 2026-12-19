'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LogOut, Plane } from 'lucide-react';
import { NAV } from '@/lib/nav';
import { useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { NotificationBell } from '@/components/notification-bell';

export function Sidebar() {
  const pathname = usePathname();
  const { me, can, logout } = useSession();
  // Longest matching href wins, so /account/sessions doesn't also light up /account.
  const activeHref = NAV.flatMap((s) => s.items.map((i) => i.href))
    .filter((href) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.length - a.length)[0];

  return (
    <aside className="flex w-64 shrink-0 flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-14 items-center gap-2 px-5">
        <span className="flex size-7 items-center justify-center rounded-md bg-white/15">
          <Plane className="size-4" />
        </span>
        <span className="font-semibold tracking-tight">LeadPilot</span>
        <NotificationBell className="ml-auto" />
      </div>
      <nav aria-label="Main navigation" className="flex-1 overflow-y-auto px-3 py-2">
        {NAV.map((section) => {
          const items = section.items.filter((i) => !i.permissions || can(...i.permissions));
          if (!items.length) return null;
          return (
            <div key={section.title} className="mb-4">
              <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-sidebar-muted">{section.title}</div>
              <ul className="grid gap-0.5">
                {items.map((item) => {
                  const active = item.href === activeHref;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-sidebar-accent',
                          active && 'bg-sidebar-accent font-medium text-white',
                        )}
                      >
                        <item.icon className="size-4 opacity-80" />
                        <span className="flex-1">{item.label}</span>
                        {item.phase ? <span className="rounded bg-white/10 px-1.5 text-[10px] text-sidebar-muted">P{item.phase}</span> : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
      <div className="border-t border-white/10 p-3">
        <div className="px-2 pb-2">
          <div className="truncate text-sm font-medium">{me.name}</div>
          <div className="truncate text-xs text-sidebar-muted">{me.role.name}</div>
        </div>
        <button
          onClick={logout}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-sidebar-muted hover:bg-sidebar-accent hover:text-white"
        >
          <LogOut className="size-4" /> Sign out
        </button>
      </div>
    </aside>
  );
}
