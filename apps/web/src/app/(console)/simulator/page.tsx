'use client';

import * as React from 'react';
import { MessageCircle, Send } from 'lucide-react';
import type { WaNumberItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { PageHeader, RequirePage } from '@/components/page';
import type { Notice } from '@/components/messaging/common';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

interface Outbox {
  email: { providerMsgId: string; to: string; subject: string; text: string; trackingToken: string | null }[];
  whatsapp: { providerMsgId: string; kind: 'template' | 'text'; to: string; templateName?: string; params?: string[]; text?: string }[];
}

export default function SimulatorPage() {
  return (
    <RequirePage permission="channels:manage">
      <Simulator />
    </RequirePage>
  );
}

/** Plays the part of Meta and the person's phone, so the WhatsApp flow can be tried without a real number. */
function Simulator() {
  const outbox = useApi<Outbox>('/dev/outbox');
  const numbers = useApi<WaNumberItem[]>('/channels/whatsapp-numbers');
  const [from, setFrom] = React.useState('+923001234567');
  const [name, setName] = React.useState('');
  const [text, setText] = React.useState('Hi, I saw your email. Can you tell me more?');
  const [msgId, setMsgId] = React.useState('');
  const [status, setStatus] = React.useState('delivered');
  const [numberId, setNumberId] = React.useState('');
  const [rating, setRating] = React.useState('YELLOW');
  const [notice, setNotice] = React.useState<Notice>(null);
  const { reload } = outbox;
  React.useEffect(() => {
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [reload]);

  async function simulate(body: object, done: string) {
    try {
      await api('/dev/simulate/whatsapp', { method: 'POST', json: body });
      setNotice({ kind: 'success', text: done });
      outbox.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  if (outbox.error) {
    return (
      <>
        <PageHeader title="WhatsApp simulator" />
        <Alert variant="error">The simulators are off here (they never run in production). {outbox.error}</Alert>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="WhatsApp simulator"
        description="Development only. Plays Meta and the customer’s phone: send an inbound message, a delivery status or a quality change, through the same pipeline as real webhooks. Real numbers are never contacted."
      />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>A customer messages you</CardTitle>
            <CardDescription>Opens the 24-hour window and counts as their WhatsApp opt-in. Try “STOP” or “بند کریں” to opt out.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void simulate({ type: 'message', from, text, profileName: name || undefined }, `Message from ${from} received.`);
              }}
            >
              <Field label="From (E.164)" htmlFor="sim-from">
                <Input id="sim-from" required value={from} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Field label="Profile name" htmlFor="sim-name">
                <Input id="sim-name" value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Message" htmlFor="sim-text">
                <Input id="sim-text" required value={text} onChange={(e) => setText(e.target.value)} />
              </Field>
              <Button type="submit">
                <MessageCircle /> Receive message
              </Button>
            </form>
          </CardContent>
        </Card>
        <div className="grid gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Delivery status</CardTitle>
            </CardHeader>
            <CardContent>
              <form
                className="flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void simulate({ type: 'status', providerMsgId: msgId, status }, `Marked ${status}.`);
                }}
              >
                <Input className="max-w-64" aria-label="Message ID" placeholder="Message ID from the outbox" required value={msgId} onChange={(e) => setMsgId(e.target.value)} />
                <Select className="w-36" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
                  {['sent', 'delivered', 'read', 'failed'].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </Select>
                <Button type="submit" variant="outline">
                  <Send /> Send status
                </Button>
              </form>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Quality rating change</CardTitle>
              <CardDescription>A drop pauses the number’s running campaigns.</CardDescription>
            </CardHeader>
            <CardContent>
              <form
                className="flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void simulate({ type: 'quality', phoneNumberId: numberId, rating }, `Quality set to ${rating}.`);
                }}
              >
                <Select className="max-w-64" aria-label="Number" required value={numberId} onChange={(e) => setNumberId(e.target.value)}>
                  <option value="">Number…</option>
                  {numbers.data?.map((n) => (
                    <option key={n.id} value={n.phoneNumberId}>
                      {n.displayNumber} ({n.qualityRating})
                    </option>
                  ))}
                </Select>
                <Select className="w-32" aria-label="Rating" value={rating} onChange={(e) => setRating(e.target.value)}>
                  {['GREEN', 'YELLOW', 'RED'].map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </Select>
                <Button type="submit" variant="outline">
                  Apply
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
      <h2 className="mb-3 mt-8 text-lg font-semibold">WhatsApp outbox (mock)</h2>
      <div className="rounded-xl border bg-card">
        <Table>
          <THead>
            <TR>
              <TH>Message ID</TH>
              <TH>To</TH>
              <TH>Content</TH>
            </TR>
          </THead>
          <TBody>
            {outbox.data?.whatsapp.map((m) => (
              <TR key={m.providerMsgId} data-testid="wa-outbox-row">
                <TD>
                  <button className="font-mono text-xs text-primary hover:underline" onClick={() => setMsgId(m.providerMsgId)} title="Use in the status form">
                    {m.providerMsgId}
                  </button>
                </TD>
                <TD className="text-xs">{m.to}</TD>
                <TD className="text-sm">{m.kind === 'template' ? `Template ${m.templateName} (${(m.params ?? []).join(', ')})` : m.text}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
    </>
  );
}
