'use client';

import * as React from 'react';
import { Bot, Clock, Send, User } from 'lucide-react';
import type { ConversationDetail, ConversationListItem, Paginated, SendChannel, TemplateItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useSession } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { ChannelBadge, DryRunBadge, Pager, useCountdown, when } from '@/components/messaging/common';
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

function Inbox() {
  const [channel, setChannel] = React.useState<SendChannel | ''>('');
  const [search, setSearch] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [selected, setSelected] = React.useState<string | null>(null);
  const q = new URLSearchParams({ page: String(page), pageSize: '30', ...(channel ? { channel } : {}), ...(search ? { search } : {}) });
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
        description="Every email and WhatsApp thread in one place. Replies to campaigns land here. The CRO agent will answer these in Phase 4; until then your team replies."
        actions={<DryRunBadge />}
      />
      <div className="grid min-h-[70vh] gap-4 lg:grid-cols-[360px_1fr]">
        <div className="flex flex-col rounded-xl border bg-card">
          <div className="grid gap-2 border-b p-3">
            <Input placeholder="Search company…" aria-label="Search conversations" value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} />
            <Select aria-label="Channel" value={channel} onChange={(e) => (setChannel(e.target.value as SendChannel | ''), setPage(1))}>
              <option value="">All channels</option>
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
            </Select>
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
                    <ChannelBadge channel={c.channel} />
                  </div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    {c.lastMessage?.direction === 'inbound' ? <Badge variant="default">new reply</Badge> : null}
                    {c.status !== 'open' ? <Badge variant="secondary">{c.status.replace('_', ' ')}</Badge> : null}
                    <span className="truncate">{c.lastMessage?.body}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
          {list.data && !list.data.items.length ? <Empty>No conversations yet.</Empty> : null}
          {list.data ? (
            <div className="border-t px-3 pb-2">
              <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
            </div>
          ) : null}
        </div>
        <div className="rounded-xl border bg-card">{selected ? <Thread id={selected} onChange={reload} /> : <Empty>Choose a conversation.</Empty>}</div>
      </div>
    </>
  );
}

function Thread({ id, onChange }: { id: string; onChange: () => void }) {
  const { can } = useSession();
  const detail = useApi<ConversationDetail>(`/conversations/${id}`);
  const templates = useApi<TemplateItem[]>('/templates?channel=whatsapp');
  const [text, setText] = React.useState('');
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

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/conversations/${id}/reply`, { method: 'POST', json: isWa && !windowOpen ? { templateId } : { text } });
      setText('');
      setTemplateId('');
      detail.reload();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div>
          <div className="font-semibold">{c.company.name}</div>
          <div className="text-xs text-muted-foreground">
            {c.contact.name ?? 'Contact'} · {c.contact.address}
            {c.subject ? ` · ${c.subject}` : ''}
          </div>
        </div>
        <div className="flex items-center gap-2">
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
          <Badge variant="outline">{c.assignedAgent === 'cro' ? 'CRO agent (Phase 4)' : 'Staff'}</Badge>
        </div>
      </div>
      <ol className="flex-1 space-y-3 overflow-y-auto p-4" data-testid="messages">
        {c.messages.map((m) => (
          <li key={m.id} className={cn('flex', m.direction === 'outbound' ? 'justify-end' : 'justify-start')}>
            <div className={cn('max-w-[75%] rounded-lg px-3 py-2 text-sm', m.direction === 'outbound' ? 'bg-primary/10' : 'bg-muted')}>
              <div className="whitespace-pre-wrap">{m.body}</div>
              <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                {m.direction === 'outbound' ? m.aiGenerated ? <Bot className="size-3" /> : <User className="size-3" /> : null}
                {m.sentBy?.name ?? (m.campaign ? `Campaign: ${m.campaign.name}` : null)}
                <span>{when(m.createdAt)}</span>
                {m.status ? <span>· {m.status}</span> : null}
                {m.error ? <span className="text-destructive">· {m.error}</span> : null}
              </div>
            </div>
          </li>
        ))}
      </ol>
      {can('conversations:reply') ? (
        <form onSubmit={send} className="grid gap-2 border-t p-3">
          {error ? <Alert variant="error">{error}</Alert> : null}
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
              <Textarea aria-label="Reply" rows={2} value={text} onChange={(e) => setText(e.target.value)} required placeholder={isWa ? 'WhatsApp reply…' : 'Email reply…'} />
              <Button type="submit" disabled={busy || !text.trim()}>
                <Send /> Send
              </Button>
            </div>
          )}
        </form>
      ) : null}
    </div>
  );
}
