'use client';

import type { SessionItem } from '@leadpilot/shared';
import { useApi } from '@/lib/use-api';
import { PageHeader, RequirePage } from '@/components/page';
import { SessionsTable } from '@/components/sessions-table';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';

export default function AllSessionsPage() {
  return (
    <RequirePage permission="security:read">
      <AllSessions />
    </RequirePage>
  );
}

function AllSessions() {
  const sessions = useApi<SessionItem[]>('/sessions/all');
  return (
    <>
      <PageHeader title="All sessions" description="Every active sign-in across the platform. Ending another user's session needs security:manage." />
      {sessions.error ? <Alert variant="error">{sessions.error}</Alert> : null}
      <Card>{sessions.data ? <SessionsTable sessions={sessions.data} showUser onChanged={sessions.reload} /> : null}</Card>
    </>
  );
}
