'use client';

import * as React from 'react';
import { Pencil, Plus } from 'lucide-react';
import type { IndustryItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { Can } from '@/lib/session';
import { PageHeader, RequirePage } from '@/components/page';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

export default function IndustriesPage() {
  return (
    <RequirePage permission="leads:read">
      <Industries />
    </RequirePage>
  );
}

function Industries() {
  const industries = useApi<IndustryItem[]>('/industries?all=true');
  const [editing, setEditing] = React.useState<IndustryItem | 'new' | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  return (
    <>
      <PageHeader
        title="Industries"
        description="Categories for leads. The extractor matches these keywords on each company's website; when it isn't sure, an AI classifier picks from the same list."
        actions={
          <Can permission="industries:manage">
            <Button onClick={() => setEditing('new')}>
              <Plus /> New industry
            </Button>
          </Can>
        }
      />
      {notice ? (
        <Alert variant="success" className="mb-4">
          {notice}
        </Alert>
      ) : null}
      {industries.error ? <Alert variant="error">{industries.error}</Alert> : null}
      <div className="rounded-xl border bg-card">
        <Table>
          <THead>
            <TR>
              <TH>Industry</TH>
              <TH>Keywords</TH>
              <TH>Leads</TH>
              <TH>Status</TH>
              <TH className="w-12" />
            </TR>
          </THead>
          <TBody>
            {industries.data?.map((i) => (
              <TR key={i.id}>
                <TD className="font-medium">{i.name}</TD>
                <TD>
                  <div className="flex flex-wrap gap-1">
                    {i.keywords.map((k) => (
                      <Badge key={k} variant="outline">
                        {k}
                      </Badge>
                    ))}
                  </div>
                </TD>
                <TD>{i.leadCount}</TD>
                <TD>{i.active ? <Badge variant="success">Active</Badge> : <Badge variant="secondary">Inactive</Badge>}</TD>
                <TD>
                  <Can permission="industries:manage">
                    <Button variant="ghost" size="icon" aria-label={`Edit ${i.name}`} onClick={() => setEditing(i)}>
                      <Pencil />
                    </Button>
                  </Can>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
      <IndustryDialog
        industry={editing}
        onClose={() => setEditing(null)}
        onSaved={(name) => {
          setEditing(null);
          setNotice(`${name} saved. New keywords apply to the next extraction job.`);
          industries.reload();
        }}
      />
    </>
  );
}

function IndustryDialog({ industry, onClose, onSaved }: { industry: IndustryItem | 'new' | null; onClose: () => void; onSaved: (name: string) => void }) {
  const existing = industry && industry !== 'new' ? industry : null;
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setError(null), [industry]);

  return (
    <Dialog open={!!industry} onClose={onClose} title={existing ? `Edit ${existing.name}` : 'New industry'}>
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const body = {
            name: String(f.get('name')).trim(),
            keywords: String(f.get('keywords') ?? '')
              .split(',')
              .map((k) => k.trim().toLowerCase())
              .filter(Boolean),
            active: f.get('active') === 'on',
          };
          setBusy(true);
          setError(null);
          try {
            if (existing) await api(`/industries/${existing.id}`, { method: 'PATCH', json: body });
            else await api('/industries', { method: 'POST', json: body });
            onSaved(body.name);
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error ? <Alert variant="error">{error}</Alert> : null}
        <Field label="Name" htmlFor="i-name">
          <Input id="i-name" name="name" defaultValue={existing?.name} required minLength={2} maxLength={60} />
        </Field>
        <Field label="Keywords" htmlFor="i-keywords" hint="Comma-separated words or phrases that show up on these companies' websites.">
          <Input id="i-keywords" name="keywords" defaultValue={existing?.keywords.join(', ') ?? ''} required />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="active" defaultChecked={existing?.active ?? true} className="size-4 accent-[var(--primary)]" />
          Active (used for categorisation)
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
