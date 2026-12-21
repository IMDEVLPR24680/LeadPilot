'use client';

import * as React from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import type { CampaignItem, CampaignStatusValue, Paginated } from '@leadpilot/shared';
import { useApi } from '@/lib/use-api';
import { Can } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { CampaignStatusBadge, ChannelBadge, DryRunBadge, Pager, pct } from '@/components/messaging/common';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

export default function CampaignsPage() {
  return (
    <RequirePage permission="campaigns:read">
      <Campaigns />
    </RequirePage>
  );
}

function Campaigns() {
  const [status, setStatus] = React.useState<CampaignStatusValue | ''>('');
  const [page, setPage] = React.useState(1);
  const list = useApi<Paginated<CampaignItem>>(`/campaigns?page=${page}&pageSize=25${status ? `&status=${status}` : ''}`);
  const { reload } = list;
  const live = list.data?.items.some((c) => c.status === 'running') ?? false;
  React.useEffect(() => {
    if (!live) return;
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [live, reload]);

  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Outreach by email (cold, where the country rules allow) and WhatsApp (opted-in contacts only). Sends are throttled, and a campaign pauses itself if bounces pass 5% or complaints pass 0.1%."
        actions={
          <>
            <DryRunBadge />
            <Can permission="campaigns:manage">
              <Link href="/campaigns/new">
                <Button>
                  <Plus /> New campaign
                </Button>
              </Link>
            </Can>
          </>
        }
      />
      {list.error ? <Alert variant="error">{list.error}</Alert> : null}
      <div className="mb-3 w-48">
        <Select aria-label="Status" value={status} onChange={(e) => (setStatus(e.target.value as CampaignStatusValue | ''), setPage(1))}>
          <option value="">All statuses</option>
          {['draft', 'launching', 'scheduled', 'running', 'paused', 'completed', 'cancelled'].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </div>
      <div className="rounded-xl border bg-card">
        <Table>
          <THead>
            <TR>
              <TH>Campaign</TH>
              <TH>Channel</TH>
              <TH>Status</TH>
              <TH className="text-right">Recipients</TH>
              <TH className="text-right">Sent</TH>
              <TH className="text-right">Delivered</TH>
              <TH className="text-right">Opened / read</TH>
              <TH className="text-right">Replied</TH>
              <TH className="text-right">Bounced</TH>
            </TR>
          </THead>
          <TBody>
            {list.data?.items.map((c) => (
              <TR key={c.id} data-testid="campaign-row">
                <TD>
                  <Link href={`/campaigns/${c.id}`} className="font-medium text-primary hover:underline">
                    {c.name}
                  </Link>
                  <div className="text-xs text-muted-foreground">{c.template.name}</div>
                </TD>
                <TD>
                  <ChannelBadge channel={c.channel} />
                </TD>
                <TD>
                  <CampaignStatusBadge status={c.status} />
                  {c.pausedReason ? <div className="mt-1 max-w-56 text-xs text-muted-foreground">{c.pausedReason}</div> : null}
                </TD>
                <TD className="text-right">{c.stats.total}</TD>
                <TD className="text-right">{c.stats.sent}</TD>
                <TD className="text-right">{pct(c.stats.delivered, c.stats.sent)}</TD>
                <TD className="text-right">{pct(c.channel === 'email' ? c.stats.opened : c.stats.read, c.stats.sent)}</TD>
                <TD className="text-right">{pct(c.stats.replied, c.stats.sent)}</TD>
                <TD className="text-right">{pct(c.stats.bounced, c.stats.sent)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {list.data && !list.data.items.length ? <Empty>No campaigns yet.</Empty> : null}
      </div>
      {list.data ? <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} /> : null}
    </>
  );
}
