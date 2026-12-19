'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, CloudUpload, MessagesSquare } from 'lucide-react';
import { CRM_STAGES, type CrmLeadDetail, type CrmStageValue } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useSession } from '@/lib/session';
import { PageHeader, RequirePage } from '@/components/page';
import { ChannelBadge, when } from '@/components/messaging/common';
import { ScoreBreakdown } from '@/components/cro/score';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Select, Textarea } from '@/components/ui/input';
import { STAGE_LABEL, StageBadge } from '@/components/cro/stage';

export default function QualifiedLeadPage() {
  return (
    <RequirePage permission="crm:read">
      <Lead />
    </RequirePage>
  );
}

function Lead() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const router = useRouter();
  const lead = useApi<CrmLeadDetail>(`/crm/leads/${id}`);
  const assignees = useApi<{ id: string; name: string }[]>(can('crm:assign') ? '/crm/assignees' : null);
  const [note, setNote] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      lead.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (lead.error) return <Alert variant="error">{lead.error}</Alert>;
  const l = lead.data;
  if (!l) return null;

  return (
    <>
      <Link href="/qualified-leads" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> Qualified leads
      </Link>
      <PageHeader
        title={l.company.name}
        description={[l.company.industry, l.company.city, l.company.country].filter(Boolean).join(' · ')}
        actions={
          <div className="flex items-center gap-2">
            <StageBadge stage={l.stage} />
            {l.conversationId ? (
              <Button variant="outline" size="sm" onClick={() => router.push(`/conversations?id=${l.conversationId}`)}>
                <MessagesSquare /> Conversation
              </Button>
            ) : null}
          </div>
        }
      />
      {error ? (
        <Alert variant="error" className="mb-4">
          {error}
        </Alert>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Handover summary</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              <p className="whitespace-pre-wrap" data-testid="handover-summary">
                {l.handoverSummary ?? 'No summary.'}
              </p>
              <div className="grid gap-1 text-muted-foreground">
                <div>
                  Contact: <span className="text-foreground">{l.contact.name ?? '—'}</span>
                  {l.contactDetails.role ? ` (${l.contactDetails.role})` : ''}
                </div>
                {l.contactDetails.email ? <div>Email: {l.contactDetails.email}</div> : null}
                {l.contactDetails.phone ? <div>Phone: {l.contactDetails.phone}</div> : null}
                <div className="flex items-center gap-2">
                  {l.channel ? <ChannelBadge channel={l.channel} /> : null} Handed over {when(l.createdAt)}
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Notes</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              {can('crm:update') ? (
                <form
                  className="grid gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      await api(`/crm/leads/${id}/notes`, { method: 'POST', json: { body: note } });
                      setNote('');
                    });
                  }}
                >
                  <Textarea aria-label="New note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Called, sent the deck, follow up Tuesday…" required />
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={busy || !note.trim()}>
                      Add note
                    </Button>
                  </div>
                </form>
              ) : null}
              <ul className="grid gap-2" data-testid="notes">
                {l.notes.map((n) => (
                  <li key={n.id} className="rounded-lg bg-muted/50 p-2 text-sm">
                    <div className="whitespace-pre-wrap">{n.body}</div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {n.author.name} · {when(n.createdAt)}
                    </div>
                  </li>
                ))}
                {!l.notes.length ? <li className="text-sm text-muted-foreground">No notes yet.</li> : null}
              </ul>
            </CardContent>
          </Card>
        </div>
        <div className="grid content-start gap-6">
          <Card>
            <CardContent className="grid gap-3 pt-6">
              <Field label="Stage" htmlFor="stage">
                <Select
                  id="stage"
                  value={l.stage}
                  disabled={!can('crm:update') || busy}
                  onChange={(e) => run(() => api(`/crm/leads/${id}`, { method: 'PATCH', json: { stage: e.target.value as CrmStageValue } }))}
                >
                  {CRM_STAGES.map((s) => (
                    <option key={s} value={s}>
                      {STAGE_LABEL[s]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Assigned to" htmlFor="assignee">
                {can('crm:assign') ? (
                  <Select
                    id="assignee"
                    value={l.assignedTo?.id ?? ''}
                    disabled={busy}
                    onChange={(e) => run(() => api(`/crm/leads/${id}/assign`, { method: 'POST', json: { userId: e.target.value || null } }))}
                  >
                    <option value="">Unassigned</option>
                    {assignees.data?.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <div className="text-sm">{l.assignedTo?.name ?? 'Unassigned'}</div>
                )}
              </Field>
              <div className="text-xs text-muted-foreground">
                External CRM:{' '}
                {l.externalCrmId ? (
                  <Badge variant="success">{l.externalCrmId}</Badge>
                ) : l.pushStatus === 'failed' ? (
                  <Badge variant="destructive" title={l.pushError ?? undefined}>
                    push failed
                  </Badge>
                ) : (
                  'not connected'
                )}
                {can('crm:assign') && !l.externalCrmId && l.pushStatus === 'failed' ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => api(`/crm/leads/${id}/push`, { method: 'POST' }))}>
                    <CloudUpload /> Retry
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Qualification</CardTitle>
            </CardHeader>
            <CardContent>{l.qualification ? <ScoreBreakdown q={l.qualification} /> : <p className="text-sm text-muted-foreground">No score.</p>}</CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
