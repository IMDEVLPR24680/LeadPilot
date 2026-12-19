'use client';

import * as React from 'react';
import { CheckCircle2, Plus, RefreshCw, Trash2, XCircle } from 'lucide-react';
import type { ConsentModeValue, DnsRecordCheck, SendingDomainItem, SendingSettingsItem, WaNumberItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useSession } from '@/lib/session';
import { PageHeader, RequirePage } from '@/components/page';
import { DryRunBadge, when, type Notice } from '@/components/messaging/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

export default function ChannelsPage() {
  return (
    <RequirePage permission="campaigns:read">
      <Channels />
    </RequirePage>
  );
}

function Channels() {
  const [notice, setNotice] = React.useState<Notice>(null);
  const say = React.useCallback((n: Notice) => {
    setNotice(n);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);
  return (
    <>
      <PageHeader
        title="Sending settings"
        description="Who emails come from, the domains and WhatsApp numbers used, and the consent rules per country."
        actions={<DryRunBadge />}
      />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      <div className="grid gap-6">
        <Identity say={say} />
        <Domains say={say} />
        <Numbers say={say} />
        <ConsentRules say={say} />
        <Keywords say={say} />
      </div>
    </>
  );
}

type Say = (n: Notice) => void;

function Identity({ say }: { say: Say }) {
  const { can } = useSession();
  const settings = useApi<SendingSettingsItem>('/channels/settings');
  const domains = useApi<SendingDomainItem[]>('/channels/domains');
  const numbers = useApi<WaNumberItem[]>('/channels/whatsapp-numbers');
  const [form, setForm] = React.useState<SendingSettingsItem | null>(null);
  React.useEffect(() => setForm(settings.data), [settings.data]);
  if (!form) return null;
  const set = <K extends keyof SendingSettingsItem>(k: K, v: SendingSettingsItem[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const editable = can('channels:manage');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    try {
      await api('/channels/settings', {
        method: 'PUT',
        json: {
          senderName: form.senderName,
          companyName: form.companyName,
          physicalAddress: form.physicalAddress,
          fromLocalPart: form.fromLocalPart,
          replyDomain: form.replyDomain || null,
          waClickToChat: form.waClickToChat || null,
          defaultDomainId: form.defaultDomainId || null,
          defaultWaNumberId: form.defaultWaNumberId || null,
        },
      });
      say({ kind: 'success', text: 'Sending identity saved.' });
      settings.reload();
    } catch (err) {
      say({ kind: 'error', text: errorMessage(err) });
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <div>
            <CardTitle>Sending identity</CardTitle>
            <CardDescription>Shown in every email’s From line and footer. The law requires a real postal address in commercial email.</CardDescription>
          </div>
          {form.configured ? <Badge variant="success">set</Badge> : <Badge variant="warning">placeholder</Badge>}
        </div>
      </CardHeader>
      <CardContent>
        <div className="mb-4 flex flex-wrap gap-2 text-xs">
          <Badge variant="outline">Email: {form.emailProvider}</Badge>
          <Badge variant="outline">WhatsApp: {form.whatsappProvider}</Badge>
          {form.dryRun ? <Badge variant="warning">DRY_RUN on: nothing reaches real people</Badge> : null}
        </div>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <Field label="Sender name" htmlFor="i-sender">
            <Input id="i-sender" required disabled={!editable} value={form.senderName} onChange={(e) => set('senderName', e.target.value)} />
          </Field>
          <Field label="Company name" htmlFor="i-company">
            <Input id="i-company" required disabled={!editable} value={form.companyName} onChange={(e) => set('companyName', e.target.value)} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Postal address" htmlFor="i-address">
              <Input id="i-address" required disabled={!editable} value={form.physicalAddress} onChange={(e) => set('physicalAddress', e.target.value)} />
            </Field>
          </div>
          <Field label="From address (before the @)" htmlFor="i-local">
            <Input id="i-local" required disabled={!editable} value={form.fromLocalPart} onChange={(e) => set('fromLocalPart', e.target.value)} />
          </Field>
          <Field label="Reply domain" htmlFor="i-reply" hint="Where SES receives replies. Empty: reply.<sending domain>">
            <Input id="i-reply" disabled={!editable} value={form.replyDomain ?? ''} onChange={(e) => set('replyDomain', e.target.value)} />
          </Field>
          <Field label="WhatsApp click-to-chat number" htmlFor="i-wa" hint="Put in emails as {{whatsapp_link}}, so people can opt in by messaging you.">
            <Input id="i-wa" disabled={!editable} placeholder="+923001234567" value={form.waClickToChat ?? ''} onChange={(e) => set('waClickToChat', e.target.value)} />
          </Field>
          <Field label="Default sending domain" htmlFor="i-domain">
            <Select id="i-domain" disabled={!editable} value={form.defaultDomainId ?? ''} onChange={(e) => set('defaultDomainId', e.target.value)}>
              <option value="">None</option>
              {domains.data?.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.domain}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Default WhatsApp number" htmlFor="i-number">
            <Select id="i-number" disabled={!editable} value={form.defaultWaNumberId ?? ''} onChange={(e) => set('defaultWaNumberId', e.target.value)}>
              <option value="">None</option>
              {numbers.data?.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.displayNumber}
                </option>
              ))}
            </Select>
          </Field>
          {editable ? (
            <div className="sm:col-span-2 flex justify-end">
              <Button type="submit">Save identity</Button>
            </div>
          ) : null}
        </form>
      </CardContent>
    </Card>
  );
}

function Check({ label, check }: { label: string; check?: DnsRecordCheck }) {
  if (!check) return null;
  return (
    <div className="grid gap-0.5 text-xs">
      <div className="flex items-center gap-1 font-medium">
        {check.ok ? <CheckCircle2 className="size-3.5 text-success" /> : <XCircle className="size-3.5 text-destructive" />}
        {label}
        {check.ok === null ? ' (not checked)' : ''}
      </div>
      {!check.ok ? <code className="break-all text-muted-foreground">Add: {check.expected}</code> : null}
      {check.found.length ? <code className="break-all text-muted-foreground">Found: {check.found.join(' | ')}</code> : null}
      {check.note ? <span className="text-destructive">{check.note}</span> : null}
    </div>
  );
}

function Domains({ say }: { say: Say }) {
  const { can } = useSession();
  const domains = useApi<SendingDomainItem[]>('/channels/domains');
  const [domain, setDomain] = React.useState('');
  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/channels/domains', { method: 'POST', json: { domain, provider: 'ses' } });
      setDomain('');
      domains.reload();
      say({ kind: 'success', text: `${domain} added. Set up its DNS records, then run the check.` });
    } catch (err) {
      say({ kind: 'error', text: errorMessage(err) });
    }
  }
  async function check(d: SendingDomainItem) {
    try {
      const r = await api<SendingDomainItem>(`/channels/domains/${d.id}/check`, { method: 'POST' });
      domains.reload();
      say({ kind: r.verified ? 'success' : 'info', text: r.verified ? `${d.domain} passes SPF, DKIM and DMARC.` : `${d.domain} isn’t ready yet: see the records below.` });
    } catch (err) {
      say({ kind: 'error', text: errorMessage(err) });
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sending domains</CardTitle>
        <CardDescription>A domain needs SPF, DKIM and DMARC before a real email campaign can start. Caps count every campaign on the domain; start low while it warms up.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {domains.data?.map((d) => (
          <div key={d.id} className="grid gap-2 rounded-lg border p-3" data-testid="domain-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-medium">
                {d.domain} <span className="text-xs text-muted-foreground">({d.provider})</span>
              </div>
              <div className="flex items-center gap-2">
                {d.verified ? <Badge variant="success">verified</Badge> : <Badge variant="warning">not verified</Badge>}
                <span className="text-xs text-muted-foreground">
                  {d.hourlyCap}/hour · {d.dailyCap}/day · checked {when(d.checkedAt)}
                </span>
                {can('channels:manage') ? (
                  <Button size="sm" variant="outline" onClick={() => check(d)}>
                    <RefreshCw /> Check DNS
                  </Button>
                ) : null}
              </div>
            </div>
            {d.details ? (
              <div className="grid gap-2 sm:grid-cols-3">
                <Check label="SPF" check={d.details.spf} />
                <Check label="DKIM" check={d.details.dkim} />
                <Check label="DMARC" check={d.details.dmarc} />
              </div>
            ) : null}
          </div>
        ))}
        {can('channels:manage') ? (
          <form onSubmit={add} className="flex gap-2">
            <Input aria-label="New domain" placeholder="mail.yourcompany.com" required value={domain} onChange={(e) => setDomain(e.target.value)} />
            <Button type="submit" variant="outline">
              <Plus /> Add domain
            </Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Numbers({ say }: { say: Say }) {
  const { can } = useSession();
  const numbers = useApi<WaNumberItem[]>('/channels/whatsapp-numbers');
  const [phoneNumberId, setPhoneNumberId] = React.useState('');
  const [displayNumber, setDisplayNumber] = React.useState('');
  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/channels/whatsapp-numbers', { method: 'POST', json: { phoneNumberId, displayNumber } });
      setPhoneNumberId('');
      setDisplayNumber('');
      numbers.reload();
      say({ kind: 'success', text: 'Number added.' });
    } catch (err) {
      say({ kind: 'error', text: errorMessage(err) });
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>WhatsApp numbers</CardTitle>
        <CardDescription>Quality is checked daily and on every webhook. A drop pauses the number’s campaigns.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <Table>
          <THead>
            <TR>
              <TH>Number</TH>
              <TH>Phone number ID</TH>
              <TH>Quality</TH>
              <TH>Status</TH>
              <TH>Caps</TH>
            </TR>
          </THead>
          <TBody>
            {numbers.data?.map((n) => (
              <TR key={n.id}>
                <TD>
                  {n.displayNumber}
                  {n.verifiedName ? <div className="text-xs text-muted-foreground">{n.verifiedName}</div> : null}
                </TD>
                <TD className="font-mono text-xs">{n.phoneNumberId}</TD>
                <TD>
                  <Badge variant={n.qualityRating === 'GREEN' ? 'success' : n.qualityRating === 'UNKNOWN' ? 'secondary' : 'destructive'}>{n.qualityRating}</Badge>
                </TD>
                <TD>{n.status}</TD>
                <TD className="text-xs">
                  {n.hourlyCap}/hour · {n.dailyCap}/day
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {can('channels:manage') ? (
          <form onSubmit={add} className="flex flex-wrap gap-2">
            <Input className="max-w-56" aria-label="Phone number ID" placeholder="Meta phone number ID" required value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value)} />
            <Input className="max-w-56" aria-label="Display number" placeholder="+923001234567" required value={displayNumber} onChange={(e) => setDisplayNumber(e.target.value)} />
            <Button type="submit" variant="outline">
              <Plus /> Add number
            </Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}

interface RuleRow {
  country: string;
  channel: 'email' | 'whatsapp';
  mode: ConsentModeValue;
  note: string | null;
}

const MODE_LABELS: Record<ConsentModeValue, string> = {
  opt_out_ok: 'Cold outreach allowed (with opt-out)',
  consent_required: 'Opt-in needed',
  blocked: 'Never send',
};

function ConsentRules({ say }: { say: Say }) {
  const { can } = useSession();
  const rules = useApi<RuleRow[]>('/channels/consent-rules');
  const [rows, setRows] = React.useState<RuleRow[]>([]);
  React.useEffect(() => setRows(rules.data ?? []), [rules.data]);
  const editable = can('channels:manage');
  const update = (i: number, patch: Partial<RuleRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function save() {
    try {
      await api('/channels/consent-rules', { method: 'PUT', json: { rules: rows.map((r) => ({ ...r, country: r.country.trim().toUpperCase() || '*' })) } });
      rules.reload();
      say({ kind: 'success', text: 'Consent rules saved.' });
    } catch (err) {
      say({ kind: 'error', text: errorMessage(err) });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Consent rules by country</CardTitle>
        <CardDescription>
          Decides who can be sent to without opting in first. “*” covers every country without its own rule. WhatsApp always needs an opt-in (Meta policy), whatever the rule. These defaults are conservative starting points, not legal advice: check
          them with your counsel.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <Table>
          <THead>
            <TR>
              <TH>Country</TH>
              <TH>Channel</TH>
              <TH>Rule</TH>
              <TH>Note</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {rows.map((r, i) => (
              <TR key={i}>
                <TD className="w-24">
                  <Input aria-label="Country" disabled={!editable} value={r.country} maxLength={2} onChange={(e) => update(i, { country: e.target.value.toUpperCase() })} />
                </TD>
                <TD className="w-36">
                  <Select aria-label="Channel" disabled={!editable} value={r.channel} onChange={(e) => update(i, { channel: e.target.value as RuleRow['channel'] })}>
                    <option value="email">Email</option>
                    <option value="whatsapp">WhatsApp</option>
                  </Select>
                </TD>
                <TD className="w-72">
                  <Select aria-label="Rule" disabled={!editable} value={r.mode} onChange={(e) => update(i, { mode: e.target.value as ConsentModeValue })}>
                    {(Object.keys(MODE_LABELS) as ConsentModeValue[]).map((m) => (
                      <option key={m} value={m}>
                        {MODE_LABELS[m]}
                      </option>
                    ))}
                  </Select>
                </TD>
                <TD>
                  <Input aria-label="Note" disabled={!editable} value={r.note ?? ''} onChange={(e) => update(i, { note: e.target.value })} />
                </TD>
                <TD>
                  {editable ? (
                    <Button size="sm" variant="ghost" aria-label="Remove rule" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                      <Trash2 />
                    </Button>
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {editable ? (
          <div className="flex justify-between">
            <Button variant="outline" onClick={() => setRows((rs) => [...rs, { country: '', channel: 'email', mode: 'consent_required', note: null }])}>
              <Plus /> Add rule
            </Button>
            <Button onClick={save}>Save rules</Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

const LANGS = [
  { code: 'en', label: 'English' },
  { code: 'ur', label: 'Urdu' },
  { code: 'roman_ur', label: 'Roman Urdu' },
  { code: 'other', label: 'Other' },
] as const;

function Keywords({ say }: { say: Say }) {
  const { can } = useSession();
  const kw = useApi<{ keyword: string; language: string }[]>('/channels/opt-out-keywords');
  const [text, setText] = React.useState<Record<string, string>>({});
  React.useEffect(() => {
    const by: Record<string, string> = {};
    for (const l of LANGS) by[l.code] = (kw.data ?? []).filter((k) => k.language === l.code).map((k) => k.keyword).join('\n');
    setText(by);
  }, [kw.data]);
  async function save() {
    const keywords = LANGS.flatMap((l) =>
      (text[l.code] ?? '')
        .split('\n')
        .map((k) => k.trim())
        .filter(Boolean)
        .map((keyword) => ({ keyword, language: l.code })),
    );
    try {
      await api('/channels/opt-out-keywords', { method: 'PUT', json: { keywords } });
      kw.reload();
      say({ kind: 'success', text: 'Opt-out words saved.' });
    } catch (err) {
      say({ kind: 'error', text: errorMessage(err) });
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Opt-out words</CardTitle>
        <CardDescription>A reply that is just one of these (give or take “please”) opts the person out of every channel at once, and they get one confirmation. One per line.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {LANGS.map((l) => (
            <Field key={l.code} label={l.label} htmlFor={`kw-${l.code}`}>
              <Textarea id={`kw-${l.code}`} rows={8} disabled={!can('channels:manage')} dir={l.code === 'ur' ? 'rtl' : undefined} value={text[l.code] ?? ''} onChange={(e) => setText((t) => ({ ...t, [l.code]: e.target.value }))} />
            </Field>
          ))}
        </div>
        {can('channels:manage') ? (
          <div className="flex justify-end">
            <Button onClick={save}>Save words</Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
