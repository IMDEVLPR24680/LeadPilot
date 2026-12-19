'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { MeResponse, PermissionKey } from '@leadpilot/shared';
import { api } from './api';

interface SessionValue {
  me: MeResponse;
  can: (...perms: PermissionKey[]) => boolean;
  reload: () => Promise<void>;
  logout: () => Promise<void>;
}

const SessionContext = React.createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [me, setMe] = React.useState<MeResponse | null>(null);

  const reload = React.useCallback(async () => {
    const data = await api<MeResponse>('/auth/me');
    if (data.mustChangePassword) {
      router.replace('/change-password');
      return;
    }
    setMe(data);
  }, [router]);

  React.useEffect(() => {
    reload().catch(() => router.replace('/login'));
  }, [reload, router]);

  const logout = React.useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    window.location.assign('/login');
  }, []);

  if (!me) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground" aria-busy="true">
        Loading…
      </div>
    );
  }

  const can = (...perms: PermissionKey[]) => perms.every((p) => me.permissions.includes(p));
  return <SessionContext.Provider value={{ me, can, reload, logout }}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const ctx = React.useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}

/** Renders children only when every permission is held. */
export function Can({ permission, children, fallback = null }: { permission: PermissionKey | PermissionKey[]; children: React.ReactNode; fallback?: React.ReactNode }) {
  const { can } = useSession();
  const list = Array.isArray(permission) ? permission : [permission];
  return <>{can(...list) ? children : fallback}</>;
}
