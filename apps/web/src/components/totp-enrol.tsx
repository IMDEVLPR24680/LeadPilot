'use client';

import type { TwofaSetupResponse } from '@leadpilot/shared';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/alert';

/** QR code + manual key + code entry. Used by forced and self-service enrolment. */
export function TotpEnrol({
  setup,
  onConfirm,
  busy,
  error,
}: {
  setup: TwofaSetupResponse;
  onConfirm: (code: string) => void;
  busy: boolean;
  error: string | null;
}) {
  const grouped = setup.secret.match(/.{1,4}/g)?.join(' ') ?? setup.secret;
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        onConfirm(String(new FormData(e.currentTarget).get('code') ?? '').trim());
      }}
    >
      <ol className="grid list-decimal gap-1 pl-5 text-sm text-muted-foreground">
        <li>Open an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy).</li>
        <li>Scan the QR code, or enter the key by hand.</li>
        <li>Type the 6-digit code it shows.</li>
      </ol>
      <div className="flex justify-center">
        <img src={setup.qrDataUrl} alt="QR code for your authenticator app" width={180} height={180} className="rounded-md border bg-white p-1" />
      </div>
      <div className="rounded-md bg-muted px-3 py-2 text-center">
        <div className="text-xs text-muted-foreground">Setup key</div>
        <code className="font-mono text-sm tracking-wider" data-testid="totp-secret" data-secret={setup.secret}>
          {grouped}
        </code>
      </div>
      {error ? <Alert variant="error">{error}</Alert> : null}
      <Field label="6-digit code" htmlFor="code">
        <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="123456" required />
      </Field>
      <Button type="submit" disabled={busy}>
        {busy ? 'Checking…' : 'Turn on 2FA'}
      </Button>
    </form>
  );
}
