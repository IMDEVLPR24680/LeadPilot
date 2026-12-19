'use client';

import * as React from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { Paginated, UserListItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { Can, useSession } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';

interface Group {
  id: string;
  name: string;
  description: string | null;
  industry: { id: string; name: string } | null;
  members: { id: string; name: string; email: string }[];
}

export default function GroupsPage() {
  return (
    <RequirePage permission="groups:read">
      <Groups />
    </RequirePage>
  );
}

function Groups() {
  const { can } = useSession();
  const groups = useApi<Group[]>('/groups');
  const industries = useApi<{ id: string; name: string }[]>('/industries');
  const users = useApi<Paginated<UserListItem>>(can('users:read') ? '/users?pageSize=200&status=active' : null);
  const [editing, setEditing] = React.useState<Group | 'new' | null>(null);
  const [notice, setNotice] = React.useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  async function remove(g: Group) {
    if (!confirm(`Delete the group ${g.name}? Members keep their accounts.`)) return;
    try {
      await api(`/groups/${g.id}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: `${g.name} deleted.` });
      groups.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  return (
    <>
      <PageHeader
        title="Groups"
        description="Teams of staff. A group tied to an industry receives that industry's qualified leads (from Phase 4)."
        actions={
          <Can permission="groups:manage">
            <Button onClick={() => setEditing('new')}>
              <Plus /> New group
            </Button>
          </Can>
        }
      />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      {groups.error ? <Alert variant="error">{groups.error}</Alert> : null}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {groups.data?.map((g) => (
          <Card key={g.id}>
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <CardTitle>{g.name}</CardTitle>
                  <CardDescription>{g.description || 'No description'}</CardDescription>
                </div>
                <Can permission="groups:manage">
                  <div className="flex">
                    <Button variant="ghost" size="icon" aria-label={`Edit ${g.name}`} onClick={() => setEditing(g)}>
                      <Pencil />
                    </Button>
                    <Button variant="ghost" size="icon" aria-label={`Delete ${g.name}`} onClick={() => remove(g)}>
                      <Trash2 />
                    </Button>
                  </div>
                </Can>
              </div>
              {g.industry ? <Badge className="w-fit">{g.industry.name}</Badge> : null}
            </CardHeader>
            <CardContent>
              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.members.length} members</div>
              <ul className="grid gap-0.5 text-sm">
                {g.members.slice(0, 6).map((m) => (
                  <li key={m.id}>{m.name}</li>
                ))}
                {g.members.length > 6 ? <li className="text-muted-foreground">and {g.members.length - 6} more</li> : null}
              </ul>
            </CardContent>
          </Card>
        ))}
      </div>
      {groups.data?.length === 0 ? <Empty>No groups yet.</Empty> : null}

      <GroupDialog
        group={editing}
        industries={industries.data ?? []}
        users={users.data?.items ?? []}
        onClose={() => setEditing(null)}
        onSaved={(name) => {
          setEditing(null);
          setNotice({ kind: 'success', text: `${name} saved.` });
          groups.reload();
        }}
      />
    </>
  );
}

function GroupDialog({
  group,
  industries,
  users,
  onClose,
  onSaved,
}: {
  group: Group | 'new' | null;
  industries: { id: string; name: string }[];
  users: UserListItem[];
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const existing = group && group !== 'new' ? group : null;
  React.useEffect(() => setError(null), [group]);

  return (
    <Dialog open={!!group} onClose={onClose} title={existing ? `Edit ${existing.name}` : 'New group'}>
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const body = { name: f.get('name'), description: f.get('description') || undefined, industryId: f.get('industryId') || null };
          setBusy(true);
          setError(null);
          try {
            const saved = existing
              ? await api<{ id: string }>(`/groups/${existing.id}`, { method: 'PATCH', json: body })
              : await api<{ id: string }>('/groups', { method: 'POST', json: body });
            if (users.length) {
              await api(`/groups/${saved.id}/members`, { method: 'PUT', json: { userIds: f.getAll('userIds').map(String) } });
            }
            onSaved(String(f.get('name')));
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error ? <Alert variant="error">{error}</Alert> : null}
        <Field label="Name" htmlFor="g-name">
          <Input id="g-name" name="name" defaultValue={existing?.name} required />
        </Field>
        <Field label="Description" htmlFor="g-desc">
          <Input id="g-desc" name="description" defaultValue={existing?.description ?? ''} />
        </Field>
        <Field label="Industry" htmlFor="g-ind">
          <Select id="g-ind" name="industryId" defaultValue={existing?.industry?.id ?? ''}>
            <option value="">None</option>
            {industries.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </Select>
        </Field>
        {users.length ? (
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium">Members</legend>
            <div className="grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto rounded-md border p-2">
              {users.map((u) => (
                <label key={u.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="userIds" value={u.id} defaultChecked={existing?.members.some((m) => m.id === u.id)} className="size-4 accent-[var(--primary)]" />
                  {u.name}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
