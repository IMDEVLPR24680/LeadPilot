'use client';

import * as React from 'react';
import type { SecuritySettings } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useSession } from '@/lib/session';
import { PageHeader, RequirePage } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Field, Input } from '@/components/ui/input';

export default function SecuritySettingsPage() {
  return (
    <RequirePage permission="security:read">
      <Settings />
    </RequirePage>
  );
}

function Settings() {
  const { can } = useSession();
  const settings = useApi<SecuritySettings>('/security/settings');
  const roles = useApi<{ id: string; name: string; slug: string }[]>(can('roles:read') ? '/roles' : null);
  const [notice, setNotice] = React.useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const editable = can('security:manage');

  if (!settings.data) return settings.error ? <Alert variant="error">{settings.error}</Alert> : <p className="text-sm text-muted-foreground">Loading…</p>;
  const s = settings.data;

  return (
    <>
      <PageHeader title="Security settings" description="Password policy, lockout, 2FA enforcement and lead retention." />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      <form
        className="grid max-w-2xl gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const body: SecuritySettings = {
            passwordMinLength: Number(f.get('passwordMinLength')),
            passwordHistoryCount: Number(f.get('passwordHistoryCount')),
            lockoutThreshold: Number(f.get('lockoutThreshold')),
            lockoutMinutes: Number(f.get('lockoutMinutes')),
            leadRetentionDays: Number(f.get('leadRetentionDays')),
            auditRetentionMonths: Number(f.get('auditRetentionMonths')),
            webhookRetentionDays: Number(f.get('webhookRetentionDays')),
            automationEventRetentionDays: Number(f.get('automationEventRetentionDays')),
            require2faRoles: roles.data ? [...f.getAll('require2faRoles').map(String), 'super_admin'].filter((v, i, a) => a.indexOf(v) === i) : s.require2faRoles,
          };
          setBusy(true);
          try {
            await api('/security/settings', { method: 'PUT', json: body });
            setNotice({ kind: 'success', text: 'Settings saved.' });
            settings.reload();
          } catch (err) {
            setNotice({ kind: 'error', text: errorMessage(err) });
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={!editable} className="grid gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Passwords</CardTitle>
              <CardDescription>Passwords are hashed with argon2id. New passwords must mix three character types.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Minimum length" htmlFor="minlen">
                <Input id="minlen" name="passwordMinLength" type="number" min={8} max={128} defaultValue={s.passwordMinLength} />
              </Field>
              <Field label="Block reuse of last N passwords" htmlFor="hist">
                <Input id="hist" name="passwordHistoryCount" type="number" min={0} max={24} defaultValue={s.passwordHistoryCount} />
              </Field>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Account lockout</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Failed attempts before lockout" htmlFor="lt">
                <Input id="lt" name="lockoutThreshold" type="number" min={3} max={20} defaultValue={s.lockoutThreshold} />
              </Field>
              <Field label="Lockout duration (minutes)" htmlFor="lm">
                <Input id="lm" name="lockoutMinutes" type="number" min={1} max={1440} defaultValue={s.lockoutMinutes} />
              </Field>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Data retention</CardTitle>
              <CardDescription>
                Leads nobody has worked on are deleted this many days after they were last seen (GDPR storage limitation). Leads handed to the CRM are kept. Logs are cleared by a nightly job.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Keep unworked leads for (days)" htmlFor="ret">
                <Input id="ret" name="leadRetentionDays" type="number" min={30} max={3650} defaultValue={s.leadRetentionDays} />
              </Field>
              <Field label="Keep the audit log for (months)" htmlFor="ret-audit">
                <Input id="ret-audit" name="auditRetentionMonths" type="number" min={12} max={120} defaultValue={s.auditRetentionMonths} />
              </Field>
              <Field label="Keep raw webhook data for (days)" htmlFor="ret-webhook">
                <Input id="ret-webhook" name="webhookRetentionDays" type="number" min={30} max={3650} defaultValue={s.webhookRetentionDays} />
              </Field>
              <Field label="Keep automation events for (days)" htmlFor="ret-events">
                <Input id="ret-events" name="automationEventRetentionDays" type="number" min={7} max={365} defaultValue={s.automationEventRetentionDays} />
              </Field>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Require 2FA</CardTitle>
              <CardDescription>Users in these roles must set up 2FA at their next sign-in. Super Admin always requires it.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 sm:grid-cols-2">
              {(roles.data ?? []).map((r) => (
                <label key={r.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="require2faRoles"
                    value={r.slug}
                    defaultChecked={s.require2faRoles.includes(r.slug)}
                    disabled={r.slug === 'super_admin'}
                    className="size-4 accent-[var(--primary)]"
                  />
                  {r.name}
                </label>
              ))}
              {!roles.data ? <p className="text-sm text-muted-foreground">Required for: {s.require2faRoles.join(', ')}</p> : null}
            </CardContent>
          </Card>
        </fieldset>
        {editable ? (
          <Button type="submit" className="w-fit" disabled={busy}>
            {busy ? 'Saving…' : 'Save settings'}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">Read-only: changing these needs security:manage.</p>
        )}
      </form>
    </>
  );
}
