'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Ban, Pause, Play, Rocket, Trash2 } from 'lucide-react';
import { RECIPIENT_STATUSES, type CampaignItem, type Paginated, type RecipientItem, type RecipientStatusValue } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useSession } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { CampaignStatusBadge, ChannelBadge, DryRunBadge, Pager, RecipientStatusBadge, pct, recipientLabel, when, type Notice } from '@/components/messaging/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

export default function CampaignPage() {
  return (
    <RequirePage permission="campaigns:read">
      <Campaign />
    </RequirePage>
  );
}

function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <Card>
      <CardContent className="py-4">
        <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className="text-2xl font-semibold">{value}</div>
        {sub ? <div className="text-xs text-muted-foreground">{sub}</div> : null}
      </CardContent>
    </Card>
  );
}

function Campaign() {
  const { id } = useParams<{ id: string }>();
  const { can } = useSession();
  const campaign = useApi<CampaignItem>(`/campaigns/${id}`);
  const [status, setStatus] = React.useState<RecipientStatusValue | ''>('');
  const [page, setPage] = React.useState(1);
  const recipients = useApi<Paginated<RecipientItem>>(`/campaigns/${id}/recipients?page=${page}&pageSize=50${status ? `&status=${status}` : ''}`);
  const [notice, setNotice] = React.useState<Notice>(null);
  const [busy, setBusy] = React.useState(false);
  // Dev simulators answer 404 in production; hide their buttons then.
  const devTools = useApi<unknown>(can('channels:manage') ? '/dev/outbox' : null);

  const c = campaign.data;
  const { reload: reloadCampaign } = campaign;
  const { reload: reloadRecipients } = recipients;
  const live = c?.status === 'running' || c?.status === 'scheduled' || c?.status === 'launching';
  React.useEffect(() => {
    if (!live) return;
    const t = setInterval(() => {
      reloadCampaign();
      reloadRecipients();
    }, 4000);
    return () => clearInterval(t);
  }, [live, reloadCampaign, reloadRecipients]);

  async function act(action: 'launch' | 'pause' | 'resume' | 'cancel', done: string) {
    setBusy(true);
    try {
      await api(`/campaigns/${id}/${action}`, { method: 'POST' });
      setNotice({ kind: 'success', text: done });
      campaign.reload();
      recipients.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function simulate(r: RecipientItem, type: string) {
    try {
      await api('/dev/simulate/email', { method: 'POST', json: { trackingToken: r.trackingToken, type } });
      setNotice({ kind: 'success', text: `Simulated ${type} for ${r.companyName}.` });
      campaign.reload();
      recipients.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  if (campaign.error) return <Alert variant="error">{campaign.error}</Alert>;
  if (!c) return null;
  const s = c.stats;
  const canLaunch = can('campaigns:launch');

  return (
    <>
      <PageHeader
        title={c.name}
        description={`${c.template.name} · created by ${c.owner.name} · ${c.startAt ? `starts ${when(c.startAt)}` : 'starts at launch'}${c.sendWindow ? ` · ${c.sendWindow.startHour}:00–${c.sendWindow.endHour}:00 ${c.timezone}` : ''}`}
        actions={
          <>
            <DryRunBadge />
            <ChannelBadge channel={c.channel} />
            <CampaignStatusBadge status={c.status} />
          </>
        }
      />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      {c.status === 'launching' ? (
        <Alert className="mb-4" data-testid="campaign-launching">
          Building the recipient list. Large audiences take a minute or two; sending starts by itself when it is ready.
        </Alert>
      ) : null}
      {c.pausedReason ? (
        <Alert variant="error" className="mb-4">
          {c.pausedReason}
        </Alert>
      ) : null}

      {canLaunch ? (
        <div className="mb-6 flex flex-wrap gap-2">
          {c.status === 'draft' ? (
            <>
              <Button disabled={busy} onClick={() => confirm(`Launch ${c.name}? Recipients are fixed at launch.`) && act('launch', 'Launched.')}>
                <Rocket /> Launch
              </Button>
              {can('campaigns:manage') ? (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={async () => {
                    if (!confirm(`Delete the draft ${c.name}?`)) return;
                    try {
                      await api(`/campaigns/${id}`, { method: 'DELETE' });
                      window.location.assign('/campaigns');
                    } catch (err) {
                      setNotice({ kind: 'error', text: errorMessage(err) });
                    }
                  }}
                >
                  <Trash2 /> Delete draft
                </Button>
              ) : null}
            </>
          ) : null}
          {c.status === 'running' || c.status === 'scheduled' ? (
            <Button variant="outline" disabled={busy} onClick={() => act('pause', 'Paused.')}>
              <Pause /> Pause
            </Button>
          ) : null}
          {c.status === 'paused' ? (
            <Button disabled={busy} onClick={() => act('resume', 'Resumed.')}>
              <Play /> Resume
            </Button>
          ) : null}
          {c.status !== 'completed' && c.status !== 'cancelled' && c.status !== 'draft' ? (
            <Button variant="outline" disabled={busy} onClick={() => confirm('Cancel this campaign? Anyone not yet sent to will not be.') && act('cancel', 'Cancelled.')}>
              <Ban /> Cancel
            </Button>
          ) : null}
        </div>
      ) : null}

      {c.status !== 'draft' ? (
        <div className="mb-6 grid gap-3 sm:grid-cols-3 lg:grid-cols-6" data-testid="campaign-stats">
          <Stat label="Sent" value={s.sent} sub={`of ${s.total} (${s.pending + s.queued} to go)`} />
          <Stat label="Delivered" value={s.delivered} sub={pct(s.delivered, s.sent)} />
          {c.channel === 'email' ? <Stat label="Opened" value={s.opened} sub={`${pct(s.opened, s.sent)} · clicks ${s.clicked}`} /> : <Stat label="Read" value={s.read} sub={pct(s.read, s.sent)} />}
          <Stat label="Replied" value={s.replied} sub={pct(s.replied, s.sent)} />
          <Stat label="Bounced" value={s.bounced} sub={`${pct(s.bounced, s.sent)} (pauses over 5%)`} />
          <Stat label="Opted out" value={s.unsubscribed} sub={`complaints ${s.complained} (pauses over 0.1%)`} />
        </div>
      ) : (
        <Alert className="mb-6">
          This is a draft. Launching builds the recipient list from the audience, skipping anyone opted out, without consent for this channel or country, or contacted recently.{' '}
          <Link href="/channels" className="text-primary hover:underline">
            Sending settings
          </Link>
        </Alert>
      )}

      {c.status !== 'draft' ? (
        <>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Recipients</h2>
            <div className="w-56">
              <Select aria-label="Recipient status" value={status} onChange={(e) => (setStatus(e.target.value as RecipientStatusValue | ''), setPage(1))}>
                <option value="">All</option>
                {RECIPIENT_STATUSES.map((r) => (
                  <option key={r} value={r}>
                    {recipientLabel(r)}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="rounded-xl border bg-card">
            <Table>
              <THead>
                <TR>
                  <TH>Company</TH>
                  <TH>To</TH>
                  <TH>Status</TH>
                  <TH>Sent</TH>
                  <TH>Activity</TH>
                  {devTools.data && c.channel === 'email' ? <TH>Simulate (dev)</TH> : null}
                </TR>
              </THead>
              <TBody>
                {recipients.data?.items.map((r) => (
                  <TR key={r.contactId} data-testid="recipient-row">
                    <TD>
                      <div className="font-medium">{r.companyName}</div>
                      <div className="text-xs text-muted-foreground">{r.contactName}</div>
                    </TD>
                    <TD className="text-xs">{r.address ?? '—'}</TD>
                    <TD>
                      <RecipientStatusBadge status={r.status} />
                      {r.skipReason || r.failureReason ? <div className="mt-1 max-w-64 text-xs text-muted-foreground">{r.skipReason ?? r.failureReason}</div> : null}
                    </TD>
                    <TD className="text-xs">{when(r.sentAt)}</TD>
                    <TD className="space-x-1">
                      {r.openedAt ? <Badge variant="outline">opened</Badge> : null}
                      {r.clickedAt ? <Badge variant="outline">clicked</Badge> : null}
                      {r.repliedAt ? <Badge variant="success">replied</Badge> : null}
                      {r.bounced ? <Badge variant="destructive">bounced</Badge> : null}
                      {r.complained ? <Badge variant="destructive">complaint</Badge> : null}
                      {r.unsubscribed ? <Badge variant="warning">opted out</Badge> : null}
                    </TD>
                    {devTools.data && c.channel === 'email' ? (
                      <TD className="whitespace-nowrap">
                        {r.sentAt ? (
                          <Select aria-label={`Simulate event for ${r.companyName}`} value="" onChange={(e) => e.target.value && simulate(r, e.target.value)} className="h-8 w-32">
                            <option value="">Event…</option>
                            {['delivery', 'open', 'click', 'reply', 'bounce', 'complaint'].map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </Select>
                        ) : null}
                      </TD>
                    ) : null}
                  </TR>
                ))}
              </TBody>
            </Table>
            {recipients.data && !recipients.data.items.length ? <Empty>No recipients{status ? ' with this status' : ''}.</Empty> : null}
          </div>
          {recipients.data ? <Pager page={page} pageSize={recipients.data.pageSize} total={recipients.data.total} onPage={setPage} /> : null}
        </>
      ) : null}
    </>
  );
}
