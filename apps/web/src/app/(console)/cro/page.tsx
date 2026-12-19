'use client';

import * as React from 'react';
import { Bot, CheckCircle2, Plus, Send, Trash2, User } from 'lucide-react';
import {
  CRO_MODES,
  KNOWLEDGE_TYPES,
  WEIGHT_KEYS,
  type CroMode,
  type CroSettingsItem,
  type CroTurnResult,
  type IndustryItem,
  type KnowledgeItemDto,
  type KnowledgeType,
  type PlaybookWeights,
} from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { PageHeader, RequirePage } from '@/components/page';
import { DryRunBadge, when, type Notice } from '@/components/messaging/common';
import { SIGNAL_LABELS } from '@/components/cro/score';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { cn } from '@/lib/utils';

const MODE_LABEL: Record<CroMode, string> = {
  off: 'Off: staff answer everything',
  review: 'Review: the agent drafts, staff send',
  autopilot: 'Autopilot: the agent sends',
};
const TYPE_LABEL: Record<KnowledgeType, string> = { service: 'Service', faq: 'FAQ', price_range: 'Price range', link: 'Link' };

export default function CroPage() {
  return (
    <RequirePage permission="cro:manage">
      <Cro />
    </RequirePage>
  );
}

function Cro() {
  const [notice, setNotice] = React.useState<Notice>(null);
  const settings = useApi<CroSettingsItem>('/cro/settings');
  return (
    <>
      <PageHeader
        title="CRO agent"
        description="The AI assistant that answers replies, qualifies leads and hands the good ones to your sales team. It only says what the approved knowledge base says, tells people it is an AI, and asks a person whenever it is unsure."
        actions={<DryRunBadge />}
      />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      {settings.error ? <Alert variant="error">{settings.error}</Alert> : null}
      {settings.data ? (
        <div className="grid gap-6">
          <Status s={settings.data} />
          <SettingsForm key={JSON.stringify(settings.data)} s={settings.data} onSaved={(n) => (setNotice(n), settings.reload())} />
          <Knowledge onChange={settings.reload} />
          <TestChat />
        </div>
      ) : null}
    </>
  );
}

function Status({ s }: { s: CroSettingsItem }) {
  const pct = s.dailyBudgetUsd ? Math.min(100, (s.spentTodayUsd / s.dailyBudgetUsd) * 100) : 100;
  return (
    <div className="grid gap-3 sm:grid-cols-4">
      <Stat label="AI provider" value={s.llmProvider} hint={s.model} />
      <Stat label="Email" value={s.emailMode} hint={MODE_LABEL[s.emailMode]} />
      <Stat label="WhatsApp" value={s.whatsappMode} hint={MODE_LABEL[s.whatsappMode]} />
      <div className="rounded-xl border bg-card p-4">
        <div className="text-xs text-muted-foreground">Spent today (UTC)</div>
        <div className="text-xl font-semibold">
          ${s.spentTodayUsd.toFixed(2)} <span className="text-sm font-normal text-muted-foreground">of ${s.dailyBudgetUsd.toFixed(2)}</span>
        </div>
        <div className="mt-2 h-1.5 rounded bg-muted">
          <div className={cn('h-1.5 rounded', pct >= 100 ? 'bg-destructive' : 'bg-primary')} style={{ width: `${pct}%` }} />
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold capitalize">{value}</div>
      {hint ? <div className="truncate text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

function SettingsForm({ s, onSaved }: { s: CroSettingsItem; onSaved: (n: Notice) => void }) {
  const [form, setForm] = React.useState(() => ({ ...s, escalationText: s.escalationWords.join(', ') }));
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const total = WEIGHT_KEYS.reduce((a, k) => a + (form.weights[k] || 0), 0);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/cro/settings', {
        method: 'PUT',
        json: {
          agentName: form.agentName,
          serviceSummary: form.serviceSummary,
          emailMode: form.emailMode,
          whatsappMode: form.whatsappMode,
          replyDelaySeconds: form.replyDelaySeconds,
          dailyBudgetUsd: form.dailyBudgetUsd,
          handoverThreshold: form.handoverThreshold,
          weights: form.weights,
          escalationWords: form.escalationText.split(',').map((w) => w.trim()).filter(Boolean),
          maxAiTurns: form.maxAiTurns,
        },
      });
      onSaved({ kind: 'success', text: 'CRO agent settings saved.' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Settings and playbook</CardTitle>
        <CardDescription>
          Start in review mode: the agent writes a draft for each reply and staff send it. Switch a channel to autopilot once the drafts look right. Opt-outs and handovers act
          straight away in both modes.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="grid gap-4">
          {error ? <Alert variant="error">{error}</Alert> : null}
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Agent name" htmlFor="agentName" hint="It always introduces itself as an AI assistant.">
              <Input id="agentName" value={form.agentName} onChange={(e) => set('agentName', e.target.value)} required />
            </Field>
            <Field label="What we offer (one line)" htmlFor="serviceSummary">
              <Input id="serviceSummary" value={form.serviceSummary} onChange={(e) => set('serviceSummary', e.target.value)} required />
            </Field>
            <Field label="Email" htmlFor="emailMode">
              <Select id="emailMode" value={form.emailMode} onChange={(e) => set('emailMode', e.target.value as CroMode)}>
                {CRO_MODES.map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABEL[m]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="WhatsApp" htmlFor="whatsappMode">
              <Select id="whatsappMode" value={form.whatsappMode} onChange={(e) => set('whatsappMode', e.target.value as CroMode)}>
                {CRO_MODES.map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABEL[m]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Wait before answering (seconds)" htmlFor="delay" hint="Lets a prospect finish typing several messages.">
              <Input id="delay" type="number" min={0} max={3600} value={form.replyDelaySeconds} onChange={(e) => set('replyDelaySeconds', Number(e.target.value))} />
            </Field>
            <Field label="Daily AI budget (USD)" htmlFor="budget" hint="When reached, conversations go to staff until tomorrow (UTC).">
              <Input id="budget" type="number" min={0} step="0.5" value={form.dailyBudgetUsd} onChange={(e) => set('dailyBudgetUsd', Number(e.target.value))} />
            </Field>
            <Field label="Handover score" htmlFor="threshold" hint="Handover needs this score and an explicit request (call, quote, demo, details).">
              <Input id="threshold" type="number" min={1} max={100} value={form.handoverThreshold} onChange={(e) => set('handoverThreshold', Number(e.target.value))} />
            </Field>
            <Field label="Most AI replies per conversation" htmlFor="maxTurns" hint="After this a person takes over.">
              <Input id="maxTurns" type="number" min={1} max={100} value={form.maxAiTurns} onChange={(e) => set('maxAiTurns', Number(e.target.value))} />
            </Field>
          </div>
          <div>
            <div className="mb-2 text-sm font-medium">
              Playbook weights{' '}
              <span className={cn('text-xs', total === 100 ? 'text-muted-foreground' : 'text-destructive')} data-testid="weights-total">
                total {total} {total === 100 ? '' : '(must be 100)'}
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {WEIGHT_KEYS.map((k) => (
                <Field key={k} label={SIGNAL_LABELS[k]!} htmlFor={`w-${k}`}>
                  <Input
                    id={`w-${k}`}
                    type="number"
                    min={0}
                    max={100}
                    value={form.weights[k]}
                    onChange={(e) => set('weights', { ...form.weights, [k]: Number(e.target.value) } as PlaybookWeights)}
                  />
                </Field>
              ))}
            </div>
          </div>
          <Field label="Escalation words" htmlFor="words" hint="Comma-separated. A message with any of these goes straight to a person; the AI isn't asked.">
            <Textarea id="words" rows={3} value={form.escalationText} onChange={(e) => set('escalationText', e.target.value)} />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy || total !== 100}>
              Save settings
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function Knowledge({ onChange }: { onChange: () => void }) {
  const items = useApi<KnowledgeItemDto[]>('/cro/knowledge');
  const industries = useApi<IndustryItem[]>('/industries');
  const [editing, setEditing] = React.useState<KnowledgeItemDto | 'new' | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      items.reload();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>Knowledge base</CardTitle>
          <CardDescription>
            The only facts the agent may use: services, FAQs, approved price ranges and links. Only approved, active items reach it, and changing an item needs approving again.
            Replies with prices, dates, links or promises that aren’t here are held back for a person.
          </CardDescription>
        </div>
        <Button size="sm" onClick={() => setEditing('new')}>
          <Plus /> Add item
        </Button>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error ? <Alert variant="error">{error}</Alert> : null}
        {editing ? (
          <KnowledgeForm
            item={editing === 'new' ? null : editing}
            industries={industries.data ?? []}
            onDone={() => (setEditing(null), items.reload(), onChange())}
            onCancel={() => setEditing(null)}
          />
        ) : null}
        <Table>
          <THead>
            <TR>
              <TH>Type</TH>
              <TH>Title</TH>
              <TH>Industry</TH>
              <TH>Status</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {items.data?.map((k) => (
              <TR key={k.id} data-testid="knowledge-row">
                <TD>
                  <Badge variant="outline">{TYPE_LABEL[k.type]}</Badge>
                </TD>
                <TD>
                  <div className="font-medium">{k.title}</div>
                  <div className="line-clamp-2 max-w-xl text-xs text-muted-foreground">{k.body}</div>
                </TD>
                <TD>{k.industry?.name ?? 'All'}</TD>
                <TD>
                  {!k.active ? (
                    <Badge variant="secondary">inactive</Badge>
                  ) : k.approved ? (
                    <Badge variant="success" title={k.approvedBy ? `${k.approvedBy.name}, ${when(k.approvedAt)}` : undefined}>
                      approved
                    </Badge>
                  ) : (
                    <Badge variant="warning">needs approval</Badge>
                  )}
                </TD>
                <TD className="whitespace-nowrap text-right">
                  {!k.approved ? (
                    <Button size="sm" variant="outline" onClick={() => run(() => api(`/cro/knowledge/${k.id}/approve`, { method: 'POST', json: { approved: true } }))}>
                      <CheckCircle2 /> Approve
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" onClick={() => setEditing(k)}>
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Delete"
                    onClick={() => confirm(`Delete “${k.title}”?`) && run(() => api(`/cro/knowledge/${k.id}`, { method: 'DELETE' }))}
                  >
                    <Trash2 />
                  </Button>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function KnowledgeForm({ item, industries, onDone, onCancel }: { item: KnowledgeItemDto | null; industries: IndustryItem[]; onDone: () => void; onCancel: () => void }) {
  const [type, setType] = React.useState<KnowledgeType>(item?.type ?? 'faq');
  const [title, setTitle] = React.useState(item?.title ?? '');
  const [body, setBody] = React.useState(item?.body ?? '');
  const [industryId, setIndustryId] = React.useState(item?.industry?.id ?? '');
  const [active, setActive] = React.useState(item?.active ?? true);
  const [error, setError] = React.useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const json = { type, title, body, industryId: industryId || null, active };
      await api(item ? `/cro/knowledge/${item.id}` : '/cro/knowledge', { method: item ? 'PATCH' : 'POST', json });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <form onSubmit={save} className="grid gap-3 rounded-lg border p-3">
      {error ? <Alert variant="error">{error}</Alert> : null}
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Type" htmlFor="k-type">
          <Select id="k-type" value={type} onChange={(e) => setType(e.target.value as KnowledgeType)}>
            {KNOWLEDGE_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Title" htmlFor="k-title">
          <Input id="k-title" value={title} onChange={(e) => setTitle(e.target.value)} required />
        </Field>
        <Field label="Industry" htmlFor="k-industry">
          <Select id="k-industry" value={industryId} onChange={(e) => setIndustryId(e.target.value)}>
            <option value="">All industries</option>
            {industries.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="What the agent may say" htmlFor="k-body" hint={type === 'price_range' ? 'Ranges only, e.g. “PKR 150,000–400,000 per month”. Exact quotes come from staff.' : undefined}>
        <Textarea id="k-body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} required />
      </Field>
      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
        </label>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit">{item ? 'Save (needs approving again if the text changed)' : 'Add'}</Button>
        </div>
      </div>
    </form>
  );
}

function TestChat() {
  const industries = useApi<IndustryItem[]>('/industries');
  const [channel, setChannel] = React.useState<'whatsapp' | 'email'>('whatsapp');
  const [industryId, setIndustryId] = React.useState('');
  const [messages, setMessages] = React.useState<{ direction: 'inbound' | 'outbound'; body: string }[]>([]);
  const [text, setText] = React.useState('');
  const [last, setLast] = React.useState<CroTurnResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const next = [...messages, { direction: 'inbound' as const, body: text.trim() }];
    setMessages(next);
    setText('');
    setBusy(true);
    setError(null);
    try {
      const r = await api<CroTurnResult>('/cro/test', { method: 'POST', json: { channel, industryId: industryId || null, messages: next.slice(-30) } });
      setLast(r);
      if (r.reply) setMessages([...next, { direction: 'outbound', body: r.reply }]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Test conversation</CardTitle>
        <CardDescription>Write as a prospect and see what the agent would answer, its score and its action. Nothing is stored or sent; real AI calls are charged.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <div className="grid gap-3">
          <div className="grid grid-cols-2 gap-2">
            <Select aria-label="Test channel" value={channel} onChange={(e) => setChannel(e.target.value as 'whatsapp' | 'email')}>
              <option value="whatsapp">WhatsApp</option>
              <option value="email">Email</option>
            </Select>
            <Select aria-label="Test industry" value={industryId} onChange={(e) => setIndustryId(e.target.value)}>
              <option value="">No industry</option>
              {industries.data?.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          </div>
          <ol className="grid max-h-96 gap-2 overflow-y-auto rounded-lg border p-3" data-testid="test-messages">
            {messages.length ? null : <li className="text-sm text-muted-foreground">Try “What do you charge?”, “Are you a bot?” or “Yes, send me a quote, I decide here”.</li>}
            {messages.map((m, i) => (
              <li key={i} className={cn('flex', m.direction === 'outbound' ? 'justify-end' : 'justify-start')}>
                <div className={cn('max-w-[80%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm', m.direction === 'outbound' ? 'bg-violet-500/10' : 'bg-muted')}>
                  {m.direction === 'outbound' ? <Bot className="mr-1 inline size-3" /> : <User className="mr-1 inline size-3" />}
                  {m.body}
                </div>
              </li>
            ))}
          </ol>
          {error ? <Alert variant="error">{error}</Alert> : null}
          <form onSubmit={send} className="flex gap-2">
            <Input aria-label="Prospect message" value={text} onChange={(e) => setText(e.target.value)} placeholder="Prospect says…" required />
            <Button type="submit" disabled={busy || !text.trim()}>
              <Send /> {busy ? 'Thinking…' : 'Send'}
            </Button>
            <Button variant="outline" onClick={() => (setMessages([]), setLast(null))}>
              Reset
            </Button>
          </form>
        </div>
        <div className="grid content-start gap-2 text-sm" data-testid="test-result">
          {last ? (
            <>
              <div>
                Action: <Badge variant={last.action === 'continue' ? 'secondary' : last.action === 'handover' ? 'success' : 'warning'}>{last.action}</Badge>
              </div>
              <div>
                Score: <span className="font-semibold">{last.score}</span>
              </div>
              {WEIGHT_KEYS.map((k) =>
                last.breakdown[k] ? (
                  <div key={k} className="flex justify-between text-xs">
                    <span>
                      {SIGNAL_LABELS[k]}: {last.breakdown[k].signal}
                    </span>
                    <span className="text-muted-foreground">
                      {last.breakdown[k].points}/{last.breakdown[k].max}
                    </span>
                  </div>
                ) : null,
              )}
              {last.guardrail ? <Alert>{last.guardrail}</Alert> : null}
              {last.handoverSummary ? <div className="text-xs text-muted-foreground">Summary: {last.handoverSummary}</div> : null}
              <div className="text-xs text-muted-foreground">
                {last.model} · ${last.costUsd.toFixed(4)}
              </div>
            </>
          ) : (
            <p className="text-muted-foreground">The agent’s judgement shows here.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
