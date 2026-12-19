'use client';

import * as React from 'react';
import { useParams } from 'next/navigation';
import { CheckCircle2 } from 'lucide-react';
import type { UnsubscribeInfo } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/**
 * The unsubscribe link in every email. One click unsubscribes from everything; the
 * person can also say whether they'd like WhatsApp messages. Shows only a masked address.
 */
export default function UnsubscribePage() {
  const { token } = useParams<{ token: string }>();
  const [info, setInfo] = React.useState<UnsubscribeInfo | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    api<UnsubscribeInfo>(`/public/u/${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch(() => setError('This link isn’t valid. If you keep getting emails, reply to one with the word STOP.'));
  }, [token]);

  async function unsubscribe() {
    setBusy(true);
    try {
      await api(`/public/u/${encodeURIComponent(token)}`, { method: 'POST', json: {} });
      setInfo(await api<UnsubscribeInfo>(`/public/u/${encodeURIComponent(token)}`));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function whatsapp(optIn: boolean) {
    setBusy(true);
    try {
      setInfo(await api<UnsubscribeInfo>(`/public/u/${encodeURIComponent(token)}/preferences`, { method: 'POST', json: { whatsappOptIn: optIn } }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Email preferences</CardTitle>
        {info ? (
          <CardDescription>
            Messages from {info.senderCompany} to {info.maskedAddress}
          </CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className="grid gap-4">
        {error ? <Alert variant="error">{error}</Alert> : null}
        {info ? (
          info.unsubscribed ? (
            <div className="grid gap-2 text-sm" data-testid="unsubscribed">
              <div className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="size-5 text-success" /> You’re unsubscribed.
              </div>
              <p className="text-muted-foreground">We won’t email or message you again. Sorry for the bother.</p>
            </div>
          ) : (
            <>
              <p className="text-sm">Don’t want these messages? One click and we’ll stop, on every channel.</p>
              <Button onClick={unsubscribe} disabled={busy} data-testid="unsubscribe">
                Unsubscribe
              </Button>
              {info.canOptInWhatsapp ? (
                <div className="grid gap-2 border-t pt-4 text-sm">
                  <p>Or, if you’d rather hear from us on WhatsApp:</p>
                  {info.whatsappOptIn ? (
                    <Button variant="outline" disabled={busy} onClick={() => whatsapp(false)}>
                      Stop WhatsApp messages
                    </Button>
                  ) : (
                    <Button variant="outline" disabled={busy} onClick={() => whatsapp(true)}>
                      Yes, message me on WhatsApp
                    </Button>
                  )}
                </div>
              ) : null}
            </>
          )
        ) : null}
      </CardContent>
    </Card>
  );
}
