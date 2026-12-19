'use client';

import * as React from 'react';
import { Download, Trash2 } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { PageHeader, RequirePage } from '@/components/page';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';

export default function PrivacyPage() {
  return (
    <RequirePage permission="privacy:manage">
      <PageHeader
        title="Data requests"
        description="Answer a person's request to see or erase what LeadPilot holds about them (GDPR articles 15 and 17). Every request is written to the audit log."
      />
      <DataRequests />
    </RequirePage>
  );
}

function DataRequests() {
  const [notice, setNotice] = React.useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const formRef = React.useRef<HTMLFormElement>(null);

  function body() {
    const f = new FormData(formRef.current!);
    const email = String(f.get('email') ?? '').trim();
    const phone = String(f.get('phone') ?? '').trim();
    const country = String(f.get('country') ?? '').trim().toUpperCase();
    if (!email && !phone) throw new Error('Enter an email address or a phone number.');
    return { ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(country ? { country } : {}) };
  }

  async function exportData() {
    setNotice(null);
    setBusy(true);
    try {
      const data = await api<{ companies: unknown[]; contacts: unknown[] }>('/privacy/export', { method: 'POST', json: body() });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `data-request-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice({ kind: 'success', text: `Export ready: ${data.companies.length} company records and ${data.contacts.length} contacts.` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error && !('status' in err) ? err.message : errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function erase() {
    let payload;
    try {
      payload = body();
    } catch (err) {
      setNotice({ kind: 'error', text: (err as Error).message });
      return;
    }
    if (!confirm("Erase this person's data? Their contact records are deleted, their email or phone is removed from company records, and they're added to the suppression list so they're never contacted. This can't be undone.")) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{ contactsDeleted: number; companiesCleared: number; suppressed: number }>('/privacy/erase', { method: 'POST', json: payload });
      setNotice({
        kind: 'success',
        text: `Erased: ${res.contactsDeleted} contacts deleted, ${res.companiesCleared} company records cleared, ${res.suppressed} suppression entries added.`,
      });
      formRef.current?.reset();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>Find a person</CardTitle>
        <CardDescription>Matching is exact, on the stored (encrypted) email or phone.</CardDescription>
      </CardHeader>
      <CardContent>
        <form ref={formRef} className="grid gap-4" onSubmit={(e) => e.preventDefault()}>
          {notice ? <Alert variant={notice.kind}>{notice.text}</Alert> : null}
          <Field label="Email" htmlFor="p-email">
            <Input id="p-email" name="email" type="email" autoComplete="off" />
          </Field>
          <div className="grid grid-cols-[1fr_8rem] gap-3">
            <Field label="Phone" htmlFor="p-phone">
              <Input id="p-phone" name="phone" autoComplete="off" placeholder="+92 21 3456 7890" />
            </Field>
            <Field label="Country" htmlFor="p-country" hint="If no +">
              <Input id="p-country" name="country" maxLength={2} className="uppercase" placeholder="PK" />
            </Field>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={exportData} disabled={busy}>
              <Download /> Export their data
            </Button>
            <Button variant="destructive" onClick={erase} disabled={busy}>
              <Trash2 /> Erase their data
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
