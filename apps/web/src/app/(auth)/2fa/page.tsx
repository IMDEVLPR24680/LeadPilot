'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { LoginResult } from '@leadpilot/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { challenge } from '@/lib/challenge';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/alert';

export default function TwoFactorPage() {
  const router = useRouter();
  const [useRecovery, setUseRecovery] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!challenge.get()) router.replace('/login');
  }, [router]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const c = challenge.get();
    if (!c) return router.replace('/login');
    const code = String(new FormData(e.currentTarget).get('code') ?? '').trim();
    setBusy(true);
    setError(null);
    try {
      const res = await api<LoginResult>('/auth/2fa/verify', { method: 'POST', json: { challengeToken: c.token, code } });
      if (res.status === 'ok') {
        challenge.clear();
        router.replace(res.user.mustChangePassword ? '/change-password' : (c.next ?? '/dashboard'));
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CHALLENGE_INVALID') {
        challenge.clear();
        router.replace('/login');
        return;
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" noValidate>
      <div>
        <h1 className="text-lg font-semibold">Two-step verification</h1>
        <p className="text-sm text-muted-foreground">
          {useRecovery ? 'Enter one of your recovery codes. Each code works once.' : 'Enter the 6-digit code from your authenticator app.'}
        </p>
      </div>
      {error ? <Alert variant="error">{error}</Alert> : null}
      <Field label={useRecovery ? 'Recovery code' : 'Authentication code'} htmlFor="code">
        <Input
          key={useRecovery ? 'recovery' : 'totp'}
          id="code"
          name="code"
          autoComplete="one-time-code"
          inputMode={useRecovery ? 'text' : 'numeric'}
          placeholder={useRecovery ? 'abcde-12345' : '123456'}
          maxLength={useRecovery ? 11 : 6}
          required
          autoFocus
        />
      </Field>
      <Button type="submit" disabled={busy} className="w-full">
        {busy ? 'Checking…' : 'Verify'}
      </Button>
      <Button variant="link" size="sm" onClick={() => setUseRecovery((v) => !v)}>
        {useRecovery ? 'Use authenticator app instead' : 'Lost your device? Use a recovery code'}
      </Button>
    </form>
  );
}
