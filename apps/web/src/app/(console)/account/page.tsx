'use client';

import * as React from 'react';
import Link from 'next/link';
import type { TwofaSetupResponse } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';
import { PageHeader } from '@/components/page';
import { TotpEnrol } from '@/components/totp-enrol';
import { RecoveryCodes } from '@/components/recovery-codes';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';

export default function AccountPage() {
  const { me, reload } = useSession();
  const [setup, setSetup] = React.useState<TwofaSetupResponse | null>(null);
  const [codes, setCodes] = React.useState<string[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [disabling, setDisabling] = React.useState(false);
  const [regenerating, setRegenerating] = React.useState(false);

  async function start() {
    setError(null);
    try {
      setSetup(await api<TwofaSetupResponse>('/auth/2fa/setup', { method: 'POST' }));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function confirm(code: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ recoveryCodes: string[] }>('/auth/2fa/enable', { method: 'POST', json: { code } });
      setSetup(null);
      setCodes(res.recoveryCodes);
      await reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Sign-in & 2FA" description={`Signed in as ${me.email}`} />
      <div className="grid max-w-2xl gap-4">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>Two-step verification</CardTitle>
              {me.twofaEnabled ? <Badge variant="success">On</Badge> : <Badge variant="secondary">Off</Badge>}
            </div>
            <CardDescription>A code from your phone is needed at every sign-in, on top of your password.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {codes ? (
              <>
                <RecoveryCodes codes={codes} />
                <Button variant="outline" onClick={() => setCodes(null)}>
                  I&apos;ve saved them
                </Button>
              </>
            ) : setup ? (
              <TotpEnrol setup={setup} onConfirm={confirm} busy={busy} error={error} />
            ) : me.twofaEnabled ? (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setRegenerating(true)}>
                  New recovery codes
                </Button>
                <Button variant="outline" onClick={() => setDisabling(true)}>
                  Turn off 2FA
                </Button>
              </div>
            ) : (
              <>
                {error ? <Alert variant="error">{error}</Alert> : null}
                <Button className="w-fit" onClick={start}>
                  Set up 2FA
                </Button>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Password</CardTitle>
            <CardDescription>Changing it signs out your other devices.</CardDescription>
          </CardHeader>
          <CardContent>
            <Link href="/change-password" className="text-sm text-primary hover:underline">
              Change password
            </Link>
          </CardContent>
        </Card>
      </div>

      <CodeDialog
        open={disabling}
        title="Turn off 2FA"
        withPassword
        submitLabel="Turn off"
        onClose={() => setDisabling(false)}
        onSubmit={async (code, password) => {
          await api('/auth/2fa/disable', { method: 'POST', json: { code, password } });
          setDisabling(false);
          await reload();
        }}
      />
      <CodeDialog
        open={regenerating}
        title="New recovery codes"
        description="Your old codes stop working."
        submitLabel="Generate"
        onClose={() => setRegenerating(false)}
        onSubmit={async (code) => {
          const res = await api<{ recoveryCodes: string[] }>('/auth/2fa/recovery-codes', { method: 'POST', json: { code } });
          setRegenerating(false);
          setCodes(res.recoveryCodes);
        }}
      />
    </>
  );
}

function CodeDialog({
  open,
  title,
  description,
  withPassword,
  submitLabel,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  description?: string;
  withPassword?: boolean;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (code: string, password: string) => Promise<void>;
}) {
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setError(null), [open]);
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description}>
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setBusy(true);
          setError(null);
          try {
            await onSubmit(String(f.get('code') ?? '').trim(), String(f.get('password') ?? ''));
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error ? <Alert variant="error">{error}</Alert> : null}
        {withPassword ? (
          <Field label="Password" htmlFor="cd-pw">
            <Input id="cd-pw" name="password" type="password" autoComplete="current-password" required />
          </Field>
        ) : null}
        <Field label="6-digit code" htmlFor="cd-code">
          <Input id="cd-code" name="code" inputMode="numeric" maxLength={6} autoComplete="one-time-code" required />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
