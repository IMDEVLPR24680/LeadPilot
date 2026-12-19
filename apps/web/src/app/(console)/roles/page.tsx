'use client';

import * as React from 'react';
import { Lock, Plus, Save, Trash2 } from 'lucide-react';
import type { RoleMatrix } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { Can, useSession } from '@/lib/session';
import { PageHeader, RequirePage } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';

export default function RolesPage() {
  return (
    <RequirePage permission="roles:read">
      <Roles />
    </RequirePage>
  );
}

function Roles() {
  const { can, me } = useSession();
  const matrix = useApi<RoleMatrix>('/roles/matrix');
  const [draft, setDraft] = React.useState<Record<string, Set<string>>>({});
  const [notice, setNotice] = React.useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [creating, setCreating] = React.useState(false);
  const editable = can('roles:manage');

  React.useEffect(() => {
    if (matrix.data) setDraft(Object.fromEntries(matrix.data.roles.map((r) => [r.id, new Set(r.permissions)])));
  }, [matrix.data]);

  const grouped = React.useMemo(() => {
    const out = new Map<string, RoleMatrix['permissions']>();
    for (const p of matrix.data?.permissions ?? []) out.set(p.resource, [...(out.get(p.resource) ?? []), p]);
    return [...out];
  }, [matrix.data]);

  if (!matrix.data) return matrix.error ? <Alert variant="error">{matrix.error}</Alert> : <p className="text-sm text-muted-foreground">Loading…</p>;
  const roles = matrix.data.roles;

  const dirty = (roleId: string) => {
    const orig = roles.find((r) => r.id === roleId)!.permissions;
    const cur = draft[roleId];
    return !!cur && (cur.size !== orig.length || orig.some((p) => !cur.has(p)));
  };

  function toggle(roleId: string, key: string) {
    setDraft((d) => {
      const next = new Set(d[roleId]);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { ...d, [roleId]: next };
    });
  }

  async function save(roleId: string, name: string) {
    try {
      await api(`/roles/${roleId}/permissions`, { method: 'PUT', json: { permissions: [...(draft[roleId] ?? [])] } });
      setNotice({ kind: 'success', text: `${name} permissions saved. They apply immediately.` });
      matrix.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  async function remove(roleId: string, name: string) {
    if (!confirm(`Delete the ${name} role?`)) return;
    try {
      await api(`/roles/${roleId}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: `${name} deleted.` });
      matrix.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  return (
    <>
      <PageHeader
        title="Roles & permissions"
        description="What each role can do. The API enforces this on every request."
        actions={
          <Can permission="roles:manage">
            <Button onClick={() => setCreating(true)}>
              <Plus /> New role
            </Button>
          </Can>
        }
      />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}

      <Card className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="permission-matrix">
          <thead className="sticky top-0 bg-card">
            <tr className="border-b">
              <th className="p-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">Permission</th>
              {roles.map((r) => (
                <th key={r.id} className="min-w-32 p-3 text-center align-bottom">
                  <div className="flex flex-col items-center gap-1">
                    <span className="font-medium">{r.name}</span>
                    {r.isSystem ? <Badge variant="secondary">System</Badge> : null}
                    {editable && r.slug !== 'super_admin' ? (
                      <div className="flex gap-1">
                        <Button size="sm" variant={dirty(r.id) ? 'default' : 'outline'} disabled={!dirty(r.id)} onClick={() => save(r.id, r.name)}>
                          <Save /> Save
                        </Button>
                        {!r.isSystem ? (
                          <Button size="sm" variant="ghost" aria-label={`Delete ${r.name}`} onClick={() => remove(r.id, r.name)}>
                            <Trash2 />
                          </Button>
                        ) : null}
                      </div>
                    ) : r.slug === 'super_admin' ? (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Lock className="size-3" /> Always all
                      </span>
                    ) : null}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grouped.map(([resource, perms]) => (
              <React.Fragment key={resource}>
                <tr className="bg-muted/50">
                  <td colSpan={roles.length + 1} className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {resource}
                  </td>
                </tr>
                {perms.map((p) => (
                  <tr key={p.key} className="border-b last:border-0 hover:bg-muted/30">
                    <td className="px-3 py-2">
                      <div className="font-mono text-xs">{p.key}</div>
                      <div className="text-xs text-muted-foreground">{p.description}</div>
                    </td>
                    {roles.map((r) => {
                      const locked = !editable || r.slug === 'super_admin' || (r.id === me.role.id && p.key === 'roles:manage');
                      return (
                        <td key={r.id} className="text-center">
                          <input
                            type="checkbox"
                            className="size-4 accent-[var(--primary)]"
                            checked={draft[r.id]?.has(p.key) ?? false}
                            disabled={locked}
                            onChange={() => toggle(r.id, p.key)}
                            aria-label={`${r.name}: ${p.key}`}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </Card>

      <NewRoleDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(name) => {
          setCreating(false);
          setNotice({ kind: 'success', text: `${name} created. Tick its permissions, then save.` });
          matrix.reload();
        }}
      />
    </>
  );
}

function NewRoleDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (name: string) => void }) {
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  return (
    <Dialog open={open} onClose={onClose} title="New role">
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setBusy(true);
          setError(null);
          try {
            await api('/roles', {
              method: 'POST',
              json: { name: f.get('name'), slug: f.get('slug'), description: f.get('description') || undefined, dataScope: f.get('dataScope') },
            });
            onCreated(String(f.get('name')));
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error ? <Alert variant="error">{error}</Alert> : null}
        <Field label="Name" htmlFor="r-name">
          <Input id="r-name" name="name" required />
        </Field>
        <Field label="Slug" htmlFor="r-slug" hint="Lowercase letters, digits and underscores, e.g. regional_manager">
          <Input id="r-slug" name="slug" required pattern="[a-z][a-z0-9_]*" />
        </Field>
        <Field label="Description" htmlFor="r-desc">
          <Input id="r-desc" name="description" />
        </Field>
        <Field label="Lead visibility" htmlFor="r-scope" hint="Applies to leads and conversations from Phase 2 on.">
          <Select id="r-scope" name="dataScope" defaultValue="all">
            <option value="all">All leads</option>
            <option value="group">Leads of their groups</option>
            <option value="assigned_only">Only leads assigned to them</option>
          </Select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            Create role
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
