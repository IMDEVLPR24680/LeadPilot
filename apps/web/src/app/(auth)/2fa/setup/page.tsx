'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { LoginResult, TwofaSetupResponse } from '@leadpilot/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { challenge } from '@/lib/challenge';
import { TotpEnrol } from '@/components/totp-enrol';
import { RecoveryCodes } from '@/components/recovery-codes';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';

/** Forced enrolment: the user's role requires 2FA and they haven't set it up yet. */
export default function ForcedSetupPage() {
  const router = useRouter();
  const [setup, setSetup] = React.useState<TwofaSetupResponse | null>(null);
  const [codes, setCodes] = React.useState<string[] | null>(null);
  const [next, setNext] = React.useState('/dashboard');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const started = React.useRef(false);

  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    const c = challenge.get();
    if (!c) {
      router.replace('/login');
      return;
    }
    setNext(c.next ?? '/dashboard');
    api<TwofaSetupResponse>('/auth/2fa/forced-setup', { method: 'POST', json: { challengeToken: c.token } })
      .then(setSetup)
      .catch((err) => {
        if (err instanceof ApiError && err.code === 'CHALLENGE_INVALID') router.replace('/login');
        else setError(errorMessage(err));
      });
  }, [router]);

  async function confirm(code: string) {
    const c = challenge.get();
    if (!c) return router.replace('/login');
    setBusy(true);
    setError(null);
    try {
      const res = await api<LoginResult & { recoveryCodes: string[] }>('/auth/2fa/forced-enable', {
        method: 'POST',
        json: { challengeToken: c.token, code },
      });
      challenge.clear();
      if (res.status === 'ok' && res.user.mustChangePassword) setNext('/change-password');
      setCodes(res.recoveryCodes);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-lg font-semibold">{codes ? '2FA is on' : 'Set up two-step verification'}</h1>
        {!codes ? <p className="text-sm text-muted-foreground">Your role requires 2FA before you can continue.</p> : null}
      </div>
      {codes ? (
        <>
          <RecoveryCodes codes={codes} />
          <Button onClick={() => router.replace(next)}>Continue</Button>
        </>
      ) : setup ? (
        <TotpEnrol setup={setup} onConfirm={confirm} busy={busy} error={error} />
      ) : error ? (
        <Alert variant="error">{error}</Alert>
      ) : (
        <p className="text-sm text-muted-foreground">Preparing…</p>
      )}
    </div>
  );
}
