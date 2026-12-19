'use client';

import type { SessionItem } from '@leadpilot/shared';
import { api } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { PageHeader } from '@/components/page';
import { SessionsTable } from '@/components/sessions-table';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

export default function MySessionsPage() {
  const sessions = useApi<SessionItem[]>('/sessions');
  return (
    <>
      <PageHeader
        title="My sessions"
        description="Devices signed in to your account. Sign out any you don't recognise, then change your password."
        actions={
          <Button
            variant="outline"
            onClick={async () => {
              if (!confirm('Sign out everywhere, including this device?')) return;
              await api('/auth/logout-all', { method: 'POST' });
              window.location.assign('/login');
            }}
          >
            Sign out everywhere
          </Button>
        }
      />
      <Card>{sessions.data ? <SessionsTable sessions={sessions.data} onChanged={sessions.reload} /> : null}</Card>
    </>
  );
}
