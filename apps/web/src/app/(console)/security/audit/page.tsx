'use client';

import * as React from 'react';
import type { AuditLogItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Input, Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

const ENTITIES = ['', 'User', 'Role', 'RolePermission', 'Group', 'UserGroup', 'Session', 'TwofaSecret', 'SecuritySetting', 'PasswordHistory'];

export default function AuditPage() {
  return (
    <RequirePage permission="audit:read">
      <Audit />
    </RequirePage>
  );
}

function Audit() {
  const [entity, setEntity] = React.useState('');
  const [action, setAction] = React.useState('');
  const [items, setItems] = React.useState<AuditLogItem[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<string | null>(null);

  const load = React.useCallback(
    async (after?: string | null) => {
      const q = new URLSearchParams({ limit: '50', ...(entity ? { entity } : {}), ...(action ? { action } : {}), ...(after ? { cursor: after } : {}) });
      try {
        const res = await api<{ items: AuditLogItem[]; nextCursor: string | null }>(`/audit-logs?${q}`);
        setItems((prev) => (after ? [...prev, ...res.items] : res.items));
        setCursor(res.nextCursor);
        setError(null);
      } catch (err) {
        setError(errorMessage(err));
      }
    },
    [entity, action],
  );

  React.useEffect(() => {
    const t = setTimeout(() => void load(null), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <>
      <PageHeader title="Audit log" description="Every write and sign-in event. Entries cannot be changed or deleted. Personal data is redacted." />
      <Card>
        <div className="flex flex-wrap gap-2 border-b p-3">
          <Select value={entity} onChange={(e) => setEntity(e.target.value)} className="w-52" aria-label="Filter by entity">
            {ENTITIES.map((e) => (
              <option key={e} value={e}>
                {e || 'All entities'}
              </option>
            ))}
          </Select>
          <Input value={action} onChange={(e) => setAction(e.target.value.trim())} placeholder="Action, e.g. login_failed" className="max-w-xs" aria-label="Filter by action" />
        </div>
        {error ? <Alert variant="error" className="m-3">{error}</Alert> : null}
        <Table>
          <THead>
            <TR>
              <TH>When</TH>
              <TH>Actor</TH>
              <TH>Action</TH>
              <TH>Entity</TH>
              <TH>IP</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {items.map((i) => (
              <React.Fragment key={i.id}>
                <TR>
                  <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(i.createdAt)}</TD>
                  <TD>{i.actorName ?? <span className="text-muted-foreground">{i.actorType}</span>}</TD>
                  <TD>
                    <Badge variant={/fail|locked|reuse|blocked/.test(i.action) ? 'destructive' : 'secondary'}>{i.action}</Badge>
                  </TD>
                  <TD>
                    {i.entity}
                    {i.entityId ? <span className="ml-1 font-mono text-xs text-muted-foreground">{i.entityId.slice(0, 8)}</span> : null}
                  </TD>
                  <TD className="font-mono text-xs">{i.ip ?? '—'}</TD>
                  <TD>
                    {i.beforeJson || i.afterJson ? (
                      <Button variant="ghost" size="sm" onClick={() => setOpen(open === i.id ? null : i.id)}>
                        {open === i.id ? 'Hide' : 'Details'}
                      </Button>
                    ) : null}
                  </TD>
                </TR>
                {open === i.id ? (
                  <tr className="border-b bg-muted/30">
                    <td colSpan={6} className="p-3">
                      <div className="grid gap-3 md:grid-cols-2">
                        <Json label="Before" value={i.beforeJson} />
                        <Json label="After" value={i.afterJson} />
                      </div>
                      <div className="mt-2 text-xs text-muted-foreground">Request {i.requestId ?? '—'}</div>
                    </td>
                  </tr>
                ) : null}
              </React.Fragment>
            ))}
          </TBody>
        </Table>
        {items.length === 0 && !error ? <Empty>No entries.</Empty> : null}
        {cursor ? (
          <div className="border-t p-3 text-center">
            <Button variant="outline" size="sm" onClick={() => load(cursor)}>
              Load older entries
            </Button>
          </div>
        ) : null}
      </Card>
    </>
  );
}

function Json({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <pre className="max-h-64 overflow-auto rounded-md border bg-card p-2 text-xs">{value ? JSON.stringify(value, null, 2) : '—'}</pre>
    </div>
  );
}
