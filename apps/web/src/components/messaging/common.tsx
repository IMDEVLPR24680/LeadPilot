'use client';

import * as React from 'react';
import type { CampaignStatusValue, RecipientStatusValue, SendChannel } from '@leadpilot/shared';
import { Mail, MessageCircle } from 'lucide-react';
import { useApi } from '@/lib/use-api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export type Notice = { kind: 'success' | 'error' | 'info'; text: string } | null;

export function ChannelBadge({ channel }: { channel: SendChannel }) {
  return channel === 'email' ? (
    <Badge variant="outline">
      <Mail className="size-3" /> Email
    </Badge>
  ) : (
    <Badge variant="outline">
      <MessageCircle className="size-3" /> WhatsApp
    </Badge>
  );
}

const CAMPAIGN_VARIANT: Record<CampaignStatusValue, 'default' | 'secondary' | 'success' | 'warning' | 'destructive'> = {
  draft: 'secondary',
  launching: 'default',
  scheduled: 'default',
  running: 'success',
  paused: 'warning',
  completed: 'secondary',
  cancelled: 'destructive',
};

export function CampaignStatusBadge({ status }: { status: CampaignStatusValue }) {
  return <Badge variant={CAMPAIGN_VARIANT[status]}>{status}</Badge>;
}

const RECIPIENT_LABELS: Record<RecipientStatusValue, string> = {
  pending: 'Waiting',
  queued: 'Queued',
  sent: 'Sent',
  delivered: 'Delivered',
  failed: 'Failed',
  bounced: 'Bounced',
  skipped_suppressed: 'Skipped: opted out',
  skipped_no_consent: 'Skipped: no consent',
  skipped_no_address: 'Skipped: no address',
};

export function recipientLabel(s: RecipientStatusValue): string {
  return RECIPIENT_LABELS[s] ?? s;
}

export function RecipientStatusBadge({ status }: { status: RecipientStatusValue }) {
  const variant = status === 'delivered' || status === 'sent' ? 'success' : status === 'failed' || status === 'bounced' ? 'destructive' : status.startsWith('skipped') ? 'secondary' : 'default';
  return <Badge variant={variant}>{recipientLabel(status)}</Badge>;
}

/** Shows when nothing can really be sent (DRY_RUN=true): mail goes to the local catcher or the mock. */
export function DryRunBadge() {
  const health = useApi<{ dryRun?: boolean }>('/health/live');
  if (!health.data?.dryRun) return null;
  return (
    <Badge variant="warning" title="DRY_RUN is on: emails go to the local mail catcher or the mock, and WhatsApp goes to the mock. Nothing reaches real people." data-testid="dry-run-badge">
      DRY RUN
    </Badge>
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="mt-3 flex items-center justify-end gap-2 text-sm">
      <span className="text-muted-foreground">
        Page {page} of {pages} · {total} total
      </span>
      <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </div>
  );
}

export function pct(n: number, d: number): string {
  if (!d) return '—';
  return `${((n / d) * 100).toFixed(n / d < 0.01 && n > 0 ? 2 : 1)}%`;
}

export function when(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString() : '—';
}

/** "3h 12m left" for the WhatsApp 24-hour window. */
export function useCountdown(iso: string | null | undefined): string | null {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!iso) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [iso]);
  if (!iso) return null;
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return null;
  const h = Math.floor(ms / 3600_000);
  const m = Math.floor((ms % 3600_000) / 60_000);
  return `${h}h ${m}m left`;
}
