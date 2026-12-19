'use client';

import * as React from 'react';
import { ShieldAlert } from 'lucide-react';
import type { PermissionKey } from '@leadpilot/shared';
import { useSession } from '@/lib/session';

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex gap-2">{actions}</div> : null}
    </div>
  );
}

export function Forbidden() {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-24 text-center" data-testid="forbidden">
      <ShieldAlert className="size-10 text-muted-foreground" />
      <h1 className="text-lg font-semibold">You don&apos;t have access to this page</h1>
      <p className="max-w-sm text-sm text-muted-foreground">Ask an administrator if you need it.</p>
    </div>
  );
}

/** Blocks a whole page unless every permission is held. The API enforces the same rule. */
export function RequirePage({ permission, children }: { permission: PermissionKey | PermissionKey[]; children: React.ReactNode }) {
  const { can } = useSession();
  const list = Array.isArray(permission) ? permission : [permission];
  return can(...list) ? <>{children}</> : <Forbidden />;
}

export function ComingSoon({ title, phase, description }: { title: string; phase: number; description: string }) {
  return (
    <>
      <PageHeader title={title} />
      <div className="rounded-xl border border-dashed bg-card p-10 text-center">
        <div className="mx-auto mb-2 w-fit rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Phase {phase}</div>
        <p className="mx-auto max-w-md text-sm text-muted-foreground">{description}</p>
      </div>
    </>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="py-10 text-center text-sm text-muted-foreground">{children}</div>;
}
