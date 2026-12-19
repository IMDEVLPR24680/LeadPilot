'use client';

import * as React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Paginated, SendChannel, SuppressionItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { Can, useSession } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { ChannelBadge, Pager, when, type Notice } from '@/components/messaging/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

export default function SuppressionPage() {
  return (
    <RequirePage permission="suppression:read">
      <Suppression />
    </RequirePage>
  );
}

const REASONS: Record<string, string> = {
  unsubscribe: 'Unsubscribed',
  bounce: 'Hard bounce',
  complaint: 'Spam complaint',
  stop_keyword: 'Sent STOP',
  dsr_delete: 'Erasure request',
  manual: 'Added by staff',
};

function Suppression() {
  const { can } = useSession();
  const [channel, setChannel] = React.useState<SendChannel | ''>('');
  const [search, setSearch] = React.useState('');
  const [page, setPage] = React.useState(1);
  const q = new URLSearchParams({ page: String(page), pageSize: '50', ...(channel ? { channel } : {}), ...(search ? { search } : {}) });
  const list = useApi<Paginated<SuppressionItem>>(`/suppression?${q}`);
  const [adding, setAdding] = React.useState(false);
  const [notice, setNotice] = React.useState<Notice>(null);

  async function remove(item: SuppressionItem) {
    if (!confirm('Remove this entry? Only do this if the person asked to hear from you again.')) return;
    try {
      await api(`/suppression/${item.id}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: 'Entry removed.' });
      list.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  return (
    <>
      <PageHeader
        title="Suppression list"
        description="Everyone who must not be contacted. Every channel checks this list right before each send. Addresses are stored only as a keyed hash, so search needs the full email or phone number."
        actions={
          <Can permission="suppression:manage">
            <Button onClick={() => setAdding(true)}>
              <Plus /> Add
            </Button>
          </Can>
        }
      />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      {list.error ? <Alert variant="error">{list.error}</Alert> : null}
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="max-w-xs" placeholder="Exact email or +phone" aria-label="Search" value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} />
        <Select className="w-44" aria-label="Channel" value={channel} onChange={(e) => (setChannel(e.target.value as SendChannel | ''), setPage(1))}>
          <option value="">All channels</option>
          <option value="email">Email</option>
          <option value="whatsapp">WhatsApp</option>
        </Select>
      </div>
      <div className="rounded-xl border bg-card">
        <Table>
          <THead>
            <TR>
              <TH>Contact</TH>
              <TH>Channel</TH>
              <TH>Reason</TH>
              <TH>Source</TH>
              <TH>Added</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {list.data?.items.map((s) => (
              <TR key={s.id} data-testid="suppression-row">
                <TD>{s.contact ? `${s.contact.name ?? 'Contact'} · ${s.contact.companyName}` : <span className="text-muted-foreground">Not linked to a lead</span>}</TD>
                <TD>
                  <ChannelBadge channel={s.channel} />
                </TD>
                <TD>
                  <Badge variant={s.reason === 'complaint' || s.reason === 'bounce' ? 'destructive' : 'secondary'}>{REASONS[s.reason] ?? s.reason}</Badge>
                </TD>
                <TD className="text-xs text-muted-foreground">{s.source ?? '—'}</TD>
                <TD className="text-xs">{when(s.createdAt)}</TD>
                <TD className="text-right">
                  {can('suppression:manage') && s.reason !== 'dsr_delete' ? (
                    <Button size="sm" variant="ghost" onClick={() => remove(s)} aria-label="Remove entry">
                      <Trash2 />
                    </Button>
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {list.data && !list.data.items.length ? <Empty>Nobody on the list{search ? ' with that address' : ''}.</Empty> : null}
      </div>
      {list.data ? <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} /> : null}
      {adding ? (
        <AddDialog
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            setNotice({ kind: 'success', text: 'Added. This address won’t be contacted on any channel.' });
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}

function AddDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [value, setValue] = React.useState('');
  const [country, setCountry] = React.useState('');
  const [note, setNote] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api('/suppression', { method: 'POST', json: { value, country: country || undefined, note: note || undefined } });
      onAdded();
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  return (
    <Dialog open onClose={onClose} title="Add to the suppression list" description="For example, someone who asked by phone not to be contacted.">
      <form onSubmit={submit} className="grid gap-4">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <Field label="Email or phone" htmlFor="s-value" hint="Phone numbers with the country code, e.g. +923001234567">
          <Input id="s-value" required value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
        <Field label="Country (for local phone numbers)" htmlFor="s-country">
          <Input id="s-country" maxLength={2} placeholder="PK" value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} />
        </Field>
        <Field label="Note" htmlFor="s-note">
          <Input id="s-note" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">Add</Button>
        </div>
      </form>
    </Dialog>
  );
}
