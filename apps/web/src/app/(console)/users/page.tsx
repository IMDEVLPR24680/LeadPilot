'use client';

import * as React from 'react';
import { KeyRound, MoreHorizontal, Plus, ShieldOff, Trash2, UserCheck, UserX } from 'lucide-react';
import type { Paginated, UserListItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { Can, useSession } from '@/lib/session';
import { formatDateTime, relativeTime } from '@/lib/utils';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { Dialog } from '@/components/ui/dialog';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

interface RoleOption {
  id: string;
  name: string;
  slug: string;
}
interface GroupOption {
  id: string;
  name: string;
}

export default function UsersPage() {
  return (
    <RequirePage permission="users:read">
      <Users />
    </RequirePage>
  );
}

function Users() {
  const { can } = useSession();
  const [search, setSearch] = React.useState('');
  const [roleId, setRoleId] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [page, setPage] = React.useState(1);
  const query = new URLSearchParams({ page: String(page), pageSize: '25', ...(search ? { search } : {}), ...(roleId ? { roleId } : {}), ...(status ? { status } : {}) });
  const users = useApi<Paginated<UserListItem>>(`/users?${query}`);
  const roles = useApi<RoleOption[]>(can('roles:read') ? '/roles' : null);
  const groups = useApi<GroupOption[]>(can('groups:read') ? '/groups' : null);

  const [creating, setCreating] = React.useState(false);
  const [editing, setEditing] = React.useState<UserListItem | null>(null);
  const [resetting, setResetting] = React.useState<UserListItem | null>(null);
  const [notice, setNotice] = React.useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  async function act(fn: () => Promise<unknown>, success: string) {
    try {
      await fn();
      setNotice({ kind: 'success', text: success });
      users.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  const totalPages = users.data ? Math.max(1, Math.ceil(users.data.total / users.data.pageSize)) : 1;

  return (
    <>
      <PageHeader
        title="Users"
        description="People who can sign in to LeadPilot."
        actions={
          <Can permission="users:create">
            <Button onClick={() => setCreating(true)}>
              <Plus /> New user
            </Button>
          </Can>
        }
      />

      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}

      <Card>
        <div className="flex flex-wrap gap-2 border-b p-3">
          <Input
            placeholder="Search by name, or exact email"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="max-w-xs"
            aria-label="Search users"
          />
          {roles.data ? (
            <Select value={roleId} onChange={(e) => { setRoleId(e.target.value); setPage(1); }} className="w-48" aria-label="Filter by role">
              <option value="">All roles</option>
              {roles.data.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          ) : null}
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-40" aria-label="Filter by status">
            <option value="">Any status</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
          </Select>
        </div>

        {users.error ? <Alert variant="error" className="m-3">{users.error}</Alert> : null}

        <Table>
          <THead>
            <TR>
              <TH>Name</TH>
              <TH>Role</TH>
              <TH>Groups</TH>
              <TH>2FA</TH>
              <TH>Status</TH>
              <TH>Last sign-in</TH>
              <TH className="w-10" />
            </TR>
          </THead>
          <TBody>
            {users.data?.items.map((u) => (
              <TR key={u.id}>
                <TD>
                  <div className="font-medium">{u.name}</div>
                  <div className="text-xs text-muted-foreground">{u.email}</div>
                </TD>
                <TD>{u.role.name}</TD>
                <TD className="max-w-48 truncate text-muted-foreground">{u.groups.map((g) => g.name).join(', ') || '—'}</TD>
                <TD>{u.twofaEnabled ? <Badge variant="success">On</Badge> : <Badge variant="secondary">Off</Badge>}</TD>
                <TD>{u.status === 'active' ? <Badge variant="success">Active</Badge> : <Badge variant="destructive">Disabled</Badge>}</TD>
                <TD className="text-muted-foreground" title={formatDateTime(u.lastLoginAt)}>
                  {relativeTime(u.lastLoginAt)}
                </TD>
                <TD>
                  <RowMenu
                    user={u}
                    onEdit={() => setEditing(u)}
                    onResetPassword={() => setResetting(u)}
                    onToggle={() =>
                      act(
                        () => api(`/users/${u.id}/${u.status === 'active' ? 'disable' : 'enable'}`, { method: 'POST' }),
                        `${u.name} ${u.status === 'active' ? 'disabled and signed out' : 'enabled'}.`,
                      )
                    }
                    onReset2fa={() =>
                      confirm(`Turn off 2FA for ${u.name}? They will set it up again at next sign-in if their role requires it.`) &&
                      act(() => api(`/users/${u.id}/reset-2fa`, { method: 'POST' }), `2FA reset for ${u.name}.`)
                    }
                    onDelete={() =>
                      confirm(`Delete ${u.name}? They lose access straight away. Their audit history is kept.`) &&
                      act(() => api(`/users/${u.id}`, { method: 'DELETE' }), `${u.name} deleted.`)
                    }
                  />
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {users.data && users.data.items.length === 0 ? <Empty>No users match.</Empty> : null}
        {users.data && totalPages > 1 ? (
          <div className="flex items-center justify-between border-t p-3 text-sm text-muted-foreground">
            <span>
              {users.data.total} users · page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        ) : null}
      </Card>

      <UserForm
        open={creating}
        roles={roles.data ?? []}
        groups={groups.data ?? []}
        onClose={() => setCreating(false)}
        onSaved={(name) => {
          setCreating(false);
          setNotice({ kind: 'success', text: `${name} created. Share the temporary password with them securely; they must change it at first sign-in.` });
          users.reload();
        }}
      />
      <UserForm
        open={!!editing}
        user={editing ?? undefined}
        roles={roles.data ?? []}
        groups={groups.data ?? []}
        onClose={() => setEditing(null)}
        onSaved={(name) => {
          setEditing(null);
          setNotice({ kind: 'success', text: `${name} updated.` });
          users.reload();
        }}
      />
      <ResetPasswordDialog
        user={resetting}
        onClose={() => setResetting(null)}
        onDone={(name) => {
          setResetting(null);
          setNotice({ kind: 'success', text: `Temporary password set for ${name}. Their sessions were ended.` });
        }}
      />
    </>
  );
}

function RowMenu({
  user,
  onEdit,
  onResetPassword,
  onToggle,
  onReset2fa,
  onDelete,
}: {
  user: UserListItem;
  onEdit: () => void;
  onResetPassword: () => void;
  onToggle: () => void;
  onReset2fa: () => void;
  onDelete: () => void;
}) {
  const { can, me } = useSession();
  const [open, setOpen] = React.useState(false);
  const self = me.id === user.id;
  const items = [
    can('users:update') && { label: 'Edit', icon: UserCheck, onClick: onEdit },
    can('users:update') && { label: 'Set temporary password', icon: KeyRound, onClick: onResetPassword },
    can('users:update') && !self && { label: user.status === 'active' ? 'Disable' : 'Enable', icon: UserX, onClick: onToggle },
    can('security:manage') && user.twofaEnabled && { label: 'Reset 2FA', icon: ShieldOff, onClick: onReset2fa },
    can('users:delete') && !self && { label: 'Delete', icon: Trash2, onClick: onDelete, danger: true },
  ].filter(Boolean) as { label: string; icon: typeof Trash2; onClick: () => void; danger?: boolean }[];
  if (!items.length) return null;

  return (
    <div className="relative">
      <Button variant="ghost" size="icon" aria-label={`Actions for ${user.name}`} onClick={() => setOpen((o) => !o)}>
        <MoreHorizontal />
      </Button>
      {open ? (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} aria-hidden />
          <ul className="absolute right-0 z-20 mt-1 w-52 rounded-md border bg-popover p-1 shadow-md" role="menu">
            {items.map((i) => (
              <li key={i.label}>
                <button
                  role="menuitem"
                  className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted ${i.danger ? 'text-destructive' : ''}`}
                  onClick={() => {
                    setOpen(false);
                    i.onClick();
                  }}
                >
                  <i.icon className="size-4" /> {i.label}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function UserForm({
  open,
  user,
  roles,
  groups,
  onClose,
  onSaved,
}: {
  open: boolean;
  user?: UserListItem;
  roles: RoleOption[];
  groups: GroupOption[];
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const { me } = useSession();
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const assignable = roles.filter((r) => r.slug !== 'super_admin' || me.role.slug === 'super_admin');

  React.useEffect(() => setError(null), [open]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    // Only send groups when the picker was shown, so a user without groups:read can't wipe them.
    const groupIds = groups.length ? { groupIds: f.getAll('groupIds').map(String) } : {};
    // A disabled select (editing yourself) is not submitted.
    const roleId = f.get('roleId') ? { roleId: f.get('roleId') } : {};
    setBusy(true);
    setError(null);
    try {
      if (user) {
        await api(`/users/${user.id}`, { method: 'PATCH', json: { name: f.get('name'), ...roleId, ...groupIds } });
      } else {
        await api('/users', {
          method: 'POST',
          json: { email: f.get('email'), name: f.get('name'), ...roleId, temporaryPassword: f.get('temporaryPassword'), ...groupIds },
        });
      }
      onSaved(String(f.get('name')));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title={user ? `Edit ${user.name}` : 'New user'} description={user ? 'Changing the role signs the user out.' : 'They must change the temporary password at first sign-in.'}>
      <form className="grid gap-4" onSubmit={onSubmit}>
        {error ? <Alert variant="error">{error}</Alert> : null}
        {!user ? (
          <Field label="Email" htmlFor="u-email">
            <Input id="u-email" name="email" type="email" required />
          </Field>
        ) : null}
        <Field label="Name" htmlFor="u-name">
          <Input id="u-name" name="name" defaultValue={user?.name} required />
        </Field>
        <Field label="Role" htmlFor="u-role">
          <Select id="u-role" name="roleId" defaultValue={user?.role.id ?? assignable.find((r) => r.slug === 'viewer')?.id} required disabled={user?.id === me.id}>
            {(user?.role.slug === 'super_admin' && me.role.slug !== 'super_admin' ? roles : assignable).map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
        {groups.length ? (
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-sm font-medium">Groups</legend>
            <div className="grid grid-cols-2 gap-1.5">
              {groups.map((g) => (
                <label key={g.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="groupIds" value={g.id} defaultChecked={user?.groups.some((ug) => ug.id === g.id)} className="size-4 accent-[var(--primary)]" />
                  {g.name}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        {!user ? (
          <Field label="Temporary password" htmlFor="u-pw" hint="At least 12 characters, mixing three of: lowercase, uppercase, digits, symbols.">
            <Input id="u-pw" name="temporaryPassword" type="text" autoComplete="off" required />
          </Field>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : user ? 'Save' : 'Create user'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ResetPasswordDialog({ user, onClose, onDone }: { user: UserListItem | null; onClose: () => void; onDone: (name: string) => void }) {
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setError(null), [user]);

  return (
    <Dialog open={!!user} onClose={onClose} title={`Set a temporary password for ${user?.name ?? ''}`} description="Their sessions end and they must choose a new password at next sign-in.">
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!user) return;
          setBusy(true);
          try {
            await api(`/users/${user.id}/reset-password`, { method: 'POST', json: { temporaryPassword: new FormData(e.currentTarget).get('pw') } });
            onDone(user.name);
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error ? <Alert variant="error">{error}</Alert> : null}
        <Field label="Temporary password" htmlFor="reset-pw">
          <Input id="reset-pw" name="pw" type="text" autoComplete="off" required />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Set password'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
