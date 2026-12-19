'use client';

import * as React from 'react';
import Link from 'next/link';
import { AlertTriangle, Bot, Clock, Hand, Send, Sparkles, Trophy, Undo2, User } from 'lucide-react';
import type { ConversationDetail, ConversationListItem, Paginated, SendChannel, TemplateItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useSession } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { ChannelBadge, DryRunBadge, Pager, useCountdown, when } from '@/components/messaging/common';
import { ScoreBadge, ScoreBreakdown } from '@/components/cro/score';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Select, Textarea } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export default function ConversationsPage() {
  return (
    <RequirePage permission="conversations:read">
      <Inbox />
    </RequirePage>
  );
}

type View = '' | 'drafts' | 'escalated' | 'open' | 'handed_over' | 'closed' | 'opted_out';

function Inbox() {
  const [channel, setChannel] = React.useState<SendChannel | ''>('');
  const [view, setView] = React.useState<View>('');
  const [search, setSearch] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [selected, setSelected] = React.useState<string | null>(null);
  // Links from notifications: /conversations?id=…
  React.useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('id');
    if (id) setSelected(id);
  }, []);
  const q = new URLSearchParams({
    page: String(page),
    pageSize: '30',
    ...(channel ? { channel } : {}),
    ...(search ? { search } : {}),
    ...(view === 'drafts' ? { drafts: 'true' } : view ? { status: view } : {}),
  });
  const list = useApi<Paginated<ConversationListItem>>(`/conversations?${q}`);
  const { reload } = list;
  React.useEffect(() => {
    const t = setInterval(reload, 8000);
    return () => clearInterval(t);
  }, [reload]);

  return (
    <>
      <PageHeader
        title="Conversations"
        description="Every email and WhatsApp thread in one place. The CRO agent answers replies, scores the lead and hands qualified ones to your team; take over any conversation at any time."
        actions={<DryRunBadge />}
      />
      <div className="grid min-h-[70vh] gap-4 lg:grid-cols-[340px_1fr]">
        <div className="flex flex-col rounded-xl border bg-card">
          <div className="grid gap-2 border-b p-3">
            <Input placeholder="Search company…" aria-label="Search conversations" value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} />
            <div className="grid grid-cols-2 gap-2">
              <Select aria-label="Channel" value={channel} onChange={(e) => (setChannel(e.target.value as SendChannel | ''), setPage(1))}>
                <option value="">All channels</option>
                <option value="email">Email</option>
                <option value="whatsapp">WhatsApp</option>
              </Select>
              <Select aria-label="Show" value={view} onChange={(e) => (setView(e.target.value as View), setPage(1))}>
                <option value="">All</option>
                <option value="drafts">AI drafts to review</option>
                <option value="escalated">Needs a person</option>
                <option value="open">Open</option>
                <option value="handed_over">Handed over</option>
                <option value="closed">Closed</option>
                <option value="opted_out">Opted out</option>
              </Select>
            </div>
          </div>
          {list.error ? <Alert variant="error">{list.error}</Alert> : null}
          <ul className="flex-1 divide-y overflow-y-auto">
            {list.data?.items.map((c) => (
              <li key={c.id}>
                <button
                  className={cn('grid w-full gap-1 px-3 py-2.5 text-left hover:bg-muted/50', selected === c.id && 'bg-muted')}
                  onClick={() => setSelected(c.id)}
                  data-testid="conversation-item"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{c.company.name}</span>
                    <span className="flex items-center gap-1">
                      <ScoreBadge score={c.score} />
                      <ChannelBadge channel={c.channel} />
                    </span>
                  </div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    {c.hasDraft ? (
                      <Badge variant="warning">
                        <Sparkles className="size-3" /> draft
                      </Badge>
                    ) : null}
                    {c.status === 'escalated' ? <Badge variant="destructive">needs a person</Badge> : null}
                    {c.status !== 'open' && c.status !== 'escalated' ? <Badge variant="secondary">{c.status.replace('_', ' ')}</Badge> : null}
                    {c.lastMessage?.direction === 'inbound' && !c.hasDraft ? <Badge variant="default">new reply</Badge> : null}
                    <span className="truncate">{c.lastMessage?.body}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
          {list.data && !list.data.items.length ? <Empty>No conversations here.</Empty> : null}
          {list.data ? (
            <div className="border-t px-3 pb-2">
              <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
            </div>
          ) : null}
        </div>
        <div className="rounded-xl border bg-card">{selected ? <Thread key={selected} id={selected} onChange={reload} /> : <Empty>Choose a conversation.</Empty>}</div>
      </div>
    </>
  );
}

function Thread({ id, onChange }: { id: string; onChange: () => void }) {
  const { can } = useSession();
  const detail = useApi<ConversationDetail>(`/conversations/${id}`);
  const templates = useApi<TemplateItem[]>('/templates?channel=whatsapp');
  const [text, setText] = React.useState('');
  const [draftText, setDraftText] = React.useState<string | null>(null);
  const [templateId, setTemplateId] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const countdown = useCountdown(detail.data?.waWindowExpiresAt);
  const { reload } = detail;
  React.useEffect(() => {
    const t = setInterval(reload, 6000);
    return () => clearInterval(t);
  }, [reload]);

  const c = detail.data;
  if (detail.error) return <Alert variant="error">{detail.error}</Alert>;
  if (!c) return null;
  const isWa = c.channel === 'whatsapp';
  const windowOpen = !!countdown;
  const approved = templates.data?.filter((t) => t.waStatus === 'approved' && t.active) ?? [];
  const blocked = c.suppressed ? 'This contact opted out: nothing more can be sent.' : null;

  async function act(path: string, json?: object) {
    setBusy(true);
    setError(null);
    try {
      await api(`/conversations/${id}/${path}`, { method: 'POST', json });
      setDraftText(null);
      detail.reload();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    await act('reply', isWa && !windowOpen ? { templateId } : { text });
    setText('');
    setTemplateId('');
  }

  return (
    <div className="grid h-full xl:grid-cols-[1fr_260px]">
      <div className="flex min-h-0 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <div>
            <div className="font-semibold">{c.company.name}</div>
            <div className="text-xs text-muted-foreground">
              {c.contact.name ?? 'Contact'} · {c.contact.address}
              {c.subject ? ` · ${c.subject}` : ''}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isWa ? (
              windowOpen ? (
                <Badge variant="success" data-testid="wa-window">
                  <Clock className="size-3" /> 24h window: {countdown}
                </Badge>
              ) : (
                <Badge variant="secondary" data-testid="wa-window">
                  <Clock className="size-3" /> Window closed: template only
                </Badge>
              )
            ) : null}
            <Badge variant="outline" data-testid="handler">
              {c.assignedAgent === 'cro' ? (
                <>
                  <Bot className="size-3" /> CRO agent
                </>
              ) : (
                <>
                  <User className="size-3" /> {c.assignedUser?.name ?? 'Staff'}
                </>
              )}
            </Badge>
            {can('conversations:takeover') && c.status !== 'opted_out' ? (
              c.assignedAgent === 'cro' && c.status !== 'handed_over' ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => act('takeover')}>
                  <Hand /> Take over
                </Button>
              ) : (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => act('handback')}>
                  <Undo2 /> Hand back to AI
                </Button>
              )
            ) : null}
          </div>
        </div>
        {c.status === 'escalated' ? (
          <Alert variant="error" className="m-3 mb-0" data-testid="escalation">
            <AlertTriangle className="inline size-4" /> The agent stopped and asked for a person: {c.escalationReason ?? 'no reason given'}
          </Alert>
        ) : null}
        {c.crmLeadId ? (
          <Alert variant="success" className="m-3 mb-0">
            <Trophy className="inline size-4" /> Handed over as a qualified lead.{' '}
            <Link className="underline" href={`/qualified-leads/${c.crmLeadId}`}>
              Open the lead
            </Link>
          </Alert>
        ) : null}
        <ol className="flex-1 space-y-3 overflow-y-auto p-4" data-testid="messages">
          {c.messages.map((m) => (
            <li key={m.id} className={cn('flex', m.direction === 'outbound' ? 'justify-end' : 'justify-start')}>
              <div className={cn('max-w-[75%] rounded-lg px-3 py-2 text-sm', m.direction === 'outbound' ? (m.aiGenerated ? 'bg-violet-500/10' : 'bg-primary/10') : 'bg-muted')}>
                <div className="whitespace-pre-wrap">{m.body}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                  {m.direction === 'outbound' ? (
                    m.aiGenerated ? (
                      <Badge variant="outline" className="px-1 py-0 text-[10px]">
                        <Bot className="size-3" /> AI
                      </Badge>
                    ) : (
                      <User className="size-3" />
                    )
                  ) : null}
                  {m.sentBy?.name ?? (m.campaign ? `Campaign: ${m.campaign.name}` : null)}
                  <span>{when(m.createdAt)}</span>
                  {m.status ? <span>· {m.status}</span> : null}
                  {m.error ? <span className="text-destructive">· {m.error}</span> : null}
                </div>
              </div>
            </li>
          ))}
        </ol>
        {error ? (
          <Alert variant="error" className="mx-3">
            {error}
          </Alert>
        ) : null}
        {c.draft && can('conversations:reply') ? (
          <div className="grid gap-2 border-t bg-violet-500/5 p-3" data-testid="ai-draft">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="warning">
                <Sparkles className="size-3" /> AI draft
              </Badge>
              <span>
                Action: <span className="font-medium">{c.draft.action}</span> · score {c.draft.score}
              </span>
              {c.draft.guardrail ? <span className="text-muted-foreground">· {c.draft.guardrail}</span> : null}
            </div>
            {c.draft.reply ? (
              <Textarea aria-label="AI draft" rows={3} value={draftText ?? c.draft.reply} onChange={(e) => setDraftText(e.target.value)} disabled={!!blocked} />
            ) : (
              <p className="text-sm text-muted-foreground">No reply suggested.</p>
            )}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => act('draft/discard')}>
                Discard
              </Button>
              {c.draft.reply && !blocked ? (
                <Button size="sm" disabled={busy} onClick={() => act('draft/send', draftText !== null && draftText !== c.draft!.reply ? { text: draftText } : {})}>
                  <Send /> {draftText !== null && draftText !== c.draft.reply ? 'Send edited' : 'Send'}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {can('conversations:reply') ? (
          <form onSubmit={send} className="grid gap-2 border-t p-3">
            {blocked ? (
              <Alert>{blocked}</Alert>
            ) : isWa && !windowOpen ? (
              c.waOptInStatus === 'opted_in' ? (
                <div className="flex gap-2">
                  <Select aria-label="Approved template" value={templateId} onChange={(e) => setTemplateId(e.target.value)} required>
                    <option value="">Choose an approved template…</option>
                    {approved.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                  <Button type="submit" disabled={busy || !templateId}>
                    <Send /> Send
                  </Button>
                </div>
              ) : (
                <Alert>The 24-hour window is closed and this contact hasn’t opted in, so nothing can be sent until they message again.</Alert>
              )
            ) : (
              <div className="flex gap-2">
                <Textarea
                  aria-label="Reply"
                  rows={2}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  required
                  placeholder={c.assignedAgent === 'cro' ? 'Write your own reply (this takes the conversation over from the agent)…' : isWa ? 'WhatsApp reply…' : 'Email reply…'}
                />
                <Button type="submit" disabled={busy || !text.trim()}>
                  <Send /> Send
                </Button>
              </div>
            )}
          </form>
        ) : null}
      </div>
      <aside className="border-t p-4 xl:border-l xl:border-t-0">
        <h3 className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">Qualification</h3>
        {c.qualification ? <ScoreBreakdown q={c.qualification} /> : <p className="text-sm text-muted-foreground">The agent hasn’t scored this lead yet.</p>}
      </aside>
    </div>
  );
}
