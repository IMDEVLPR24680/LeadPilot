'use client';

import * as React from 'react';
import type { SessionItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { describeUserAgent, formatDateTime, relativeTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Empty } from '@/components/page';

export function SessionsTable({ sessions, showUser, onChanged }: { sessions: SessionItem[]; showUser?: boolean; onChanged: () => void }) {
  const [error, setError] = React.useState<string | null>(null);

  async function revoke(s: SessionItem) {
    if (s.current && !confirm('End this session? You will be signed out here.')) return;
    try {
      await api(`/sessions/${s.id}`, { method: 'DELETE' });
      if (s.current) window.location.assign('/login');
      else onChanged();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <>
      {error ? <Alert variant="error" className="m-3">{error}</Alert> : null}
      <Table>
        <THead>
          <TR>
            {showUser ? <TH>User</TH> : null}
            <TH>Device</TH>
            <TH>IP address</TH>
            <TH>Signed in</TH>
            <TH>Last active</TH>
            <TH className="w-24" />
          </TR>
        </THead>
        <TBody>
          {sessions.map((s) => (
            <TR key={s.id}>
              {showUser ? <TD className="font-medium">{s.userName}</TD> : null}
              <TD>
                {describeUserAgent(s.userAgent)} {s.current ? <Badge className="ml-1">This device</Badge> : null}
              </TD>
              <TD className="font-mono text-xs">{s.ip ?? '—'}</TD>
              <TD className="text-muted-foreground">{formatDateTime(s.createdAt)}</TD>
              <TD className="text-muted-foreground">{relativeTime(s.lastUsedAt)}</TD>
              <TD>
                <Button variant="outline" size="sm" onClick={() => revoke(s)}>
                  Sign out
                </Button>
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {sessions.length === 0 ? <Empty>No active sessions.</Empty> : null}
    </>
  );
}
