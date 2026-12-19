'use client';

import * as React from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { LoginResult } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { challenge, safeNext } from '@/lib/challenge';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/alert';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get('next'));
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await api<LoginResult>('/auth/login', {
        method: 'POST',
        json: { email: form.get('email'), password: form.get('password') },
      });
      if (res.status === 'ok') {
        router.replace(res.user.mustChangePassword ? '/change-password' : next);
      } else {
        challenge.set(res.challengeToken, next);
        router.push(res.status === 'mfa_required' ? '/2fa' : '/2fa/setup');
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" noValidate>
      <div>
        <h1 className="text-lg font-semibold">Sign in</h1>
        <p className="text-sm text-muted-foreground">Use your LeadPilot account.</p>
      </div>
      {error ? <Alert variant="error">{error}</Alert> : null}
      <Field label="Email" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Button type="submit" disabled={busy} className="w-full">
        {busy ? 'Signing in…' : 'Sign in'}
      </Button>
      <p className="text-center text-xs text-muted-foreground">Forgot your password? Ask an administrator to reset it.</p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <React.Suspense>
      <LoginForm />
    </React.Suspense>
  );
}
