'use client';

import * as React from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import { SERIES_LABELS, SERIES_METRICS, type AnalyticsOverview, type AnalyticsSeries, type IndustryItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { PageHeader, RequirePage } from '@/components/page';
import { DailyBars, Funnel, Kpi, RateRow, percent } from '@/components/analytics/charts';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

const PRESETS = [
  { label: 'Today', days: 1 },
  { label: '7 days', days: 7 },
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
];

function isoDay(d: Date): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
function lastDays(n: number): { from: string; to: string } {
  const to = new Date();
  return { from: isoDay(new Date(to.getTime() - (n - 1) * 86_400_000)), to: isoDay(to) };
}

export default function AnalyticsPage() {
  return (
    <RequirePage permission="analytics:read">
      <Analytics />
    </RequirePage>
  );
}

function Analytics() {
  const [range, setRange] = React.useState(lastDays(30));
  const [industryId, setIndustryId] = React.useState('');
  const [channel, setChannel] = React.useState('');
  const [tick, setTick] = React.useState(0);
  const [showTable, setShowTable] = React.useState(false);
  const industries = useApi<IndustryItem[]>('/industries');
  const qs = new URLSearchParams({ ...range, ...(industryId ? { industryId } : {}), ...(channel ? { channel } : {}) });
  const overview = useApi<AnalyticsOverview>(`/analytics/overview?${qs}`);
  const series = useApi<AnalyticsSeries>(`/analytics/series?${qs}`);
  const { reload: reloadOverview } = overview;
  const { reload: reloadSeries } = series;

  React.useEffect(() => {
    if (!tick) return;
    reloadOverview();
    reloadSeries();
  }, [tick, reloadOverview, reloadSeries]);

  // Live: refresh every minute while the page is open.
  React.useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  const recompute = async () => {
    try {
      await api('/analytics/rebuild', { method: 'POST', json: { ...range } });
      setTick((n) => n + 1);
    } catch (err) {
      window.alert(errorMessage(err));
    }
  };

  const o = overview.data;
  return (
    <>
      <PageHeader
        title="Analytics"
        description={`Extraction, outreach, the CRO agent and automation, counted for the range below${o ? ` in ${o.range.timeZone} time` : ''}. Refreshes every minute.`}
        actions={
          <Button variant="outline" onClick={recompute} title="Count closed days again from the source tables">
            <RefreshCw className="size-4" /> Recount
          </Button>
        }
      />

      <div className="mb-6 flex flex-wrap items-end gap-3" data-testid="analytics-filters">
        <div className="flex gap-1">
          {PRESETS.map((p) => {
            const r = lastDays(p.days);
            const active = r.from === range.from && r.to === range.to;
            return (
              <Button key={p.label} size="sm" variant={active ? 'default' : 'outline'} onClick={() => setRange(r)}>
                {p.label}
              </Button>
            );
          })}
        </div>
        <Field label="From" htmlFor="from">
          <Input id="from" type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} />
        </Field>
        <Field label="To" htmlFor="to">
          <Input id="to" type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} />
        </Field>
        <Field label="Industry" htmlFor="industry">
          <Select id="industry" value={industryId} onChange={(e) => setIndustryId(e.target.value)}>
            <option value="">All industries</option>
            {industries.data?.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Channel" htmlFor="channel">
          <Select id="channel" value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">Both channels</option>
            <option value="email">Email</option>
            <option value="whatsapp">WhatsApp</option>
          </Select>
        </Field>
      </div>

      {overview.error ? <Alert variant="error">{overview.error}</Alert> : null}
      {o ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi testId="kpi-leads" label="New leads" value={o.funnel[0]!.count.toLocaleString()} hint={`${o.extraction.reviewQueue} waiting for review`} />
            <Kpi testId="kpi-email-reply" label="Email reply rate" value={percent(o.email.replied)} hint={`${o.email.sent.toLocaleString()} emails sent`} />
            <Kpi testId="kpi-wa-reply" label="WhatsApp response rate" value={percent(o.whatsapp.replied)} hint={`${o.whatsapp.sent.toLocaleString()} WhatsApp sent`} />
            <Kpi testId="kpi-qualification" label="Qualification rate" value={percent(o.cro.qualificationRate)} hint={`${o.cro.handovers} handed to sales`} />
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle>Extraction</CardTitle>
                <CardDescription>Jobs started in the range</CardDescription>
              </CardHeader>
              <CardContent className="text-sm">
                <div className="flex justify-between border-b py-1.5">
                  <span className="text-muted-foreground">Success rate</span>
                  <span className="tabular-nums" data-testid="extraction-success">
                    {percent(o.extraction.successRate)} <span className="text-xs text-muted-foreground">({o.extraction.succeeded} of {o.extraction.succeeded + o.extraction.failed} finished)</span>
                  </span>
                </div>
                <div className="flex justify-between border-b py-1.5">
                  <span className="text-muted-foreground">Found / new / updated</span>
                  <span className="tabular-nums">
                    {o.extraction.found} / {o.extraction.created} / {o.extraction.merged}
                  </span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-muted-foreground">Blocked sources</span>
                  <span>{o.extraction.blockedSources ? <Badge variant="warning">{o.extraction.blockedSources}</Badge> : 0}</span>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Email</CardTitle>
                <CardDescription>{o.email.sent.toLocaleString()} sent. Opens, clicks and replies are of emails that didn’t bounce.</CardDescription>
              </CardHeader>
              <CardContent>
                <RateRow label="Delivered" rate={o.email.delivered} />
                <RateRow label="Opened" rate={o.email.opened} />
                <RateRow label="Clicked" rate={o.email.clicked} />
                <RateRow label="Replied" rate={o.email.replied} />
                <RateRow label="Bounced" rate={o.email.bounced} warnAbove={0.05} />
                <RateRow label="Complaints" rate={o.email.complained} warnAbove={0.001} />
                <RateRow label="Unsubscribed" rate={o.email.unsubscribed} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>WhatsApp</CardTitle>
                <CardDescription>
                  {o.whatsapp.sent.toLocaleString()} sent · quality {o.whatsapp.qualityRating ?? 'unknown'}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <RateRow label="Delivered" rate={o.whatsapp.delivered} />
                <RateRow label="Read" rate={o.whatsapp.read} />
                <RateRow label="Replied" rate={o.whatsapp.replied} />
                <RateRow label="Failed" rate={o.whatsapp.failed} />
                <div className="flex justify-between py-1.5 text-sm">
                  <span className="text-muted-foreground">Opted out (STOP)</span>
                  <span className="tabular-nums">{o.whatsapp.optedOut}</span>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Conversion funnel</CardTitle>
                <CardDescription>Leads with each step in the range; the percentage is of new leads.</CardDescription>
              </CardHeader>
              <CardContent>
                <Funnel steps={o.funnel} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>CRO agent</CardTitle>
                <CardDescription>
                  {o.cro.conversations} new conversations · {o.cro.aiReplies} AI replies · ${o.cro.costUsd.toFixed(2)} model cost
                </CardDescription>
              </CardHeader>
              <CardContent className="text-sm">
                <RateRow label="Qualified (of conversations with a reply)" rate={o.cro.qualificationRate} />
                <div className="flex justify-between border-b py-1.5">
                  <span className="text-muted-foreground">Average score</span>
                  <span className="tabular-nums">{o.cro.averageScore ?? '—'}</span>
                </div>
                <div className="py-1.5">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Escalated to staff</span>
                    <span className="tabular-nums">{o.cro.escalations}</span>
                  </div>
                  {o.cro.escalationReasons.map((r) => (
                    <div key={r.reason} className="flex justify-between pl-3 text-xs text-muted-foreground">
                      <span>{r.reason}</span>
                      <span className="tabular-nums">{r.count}</span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>

          <Card className="mt-4">
            <CardHeader className="flex-row items-start justify-between">
              <div>
                <CardTitle>Day by day</CardTitle>
                <CardDescription>One chart per measure, each on its own scale. Hover a bar for the day.</CardDescription>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setShowTable((s) => !s)}>
                {showTable ? 'Show charts' : 'Show as table'}
              </Button>
            </CardHeader>
            <CardContent>
              {series.error ? <Alert variant="error">{series.error}</Alert> : null}
              {series.data && !showTable ? (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {SERIES_METRICS.map((m) => (
                    <DailyBars key={m} title={SERIES_LABELS[m]} days={series.data!.days} values={series.data!.series[m]} />
                  ))}
                </div>
              ) : null}
              {series.data && showTable ? (
                <div className="max-h-96 overflow-auto">
                  <Table>
                    <THead>
                      <TR>
                        <TH>Day</TH>
                        {SERIES_METRICS.map((m) => (
                          <TH key={m} className="text-right">
                            {SERIES_LABELS[m]}
                          </TH>
                        ))}
                      </TR>
                    </THead>
                    <TBody>
                      {series.data.days.map((d, i) => (
                        <TR key={d}>
                          <TD>{d}</TD>
                          {SERIES_METRICS.map((m) => (
                            <TD key={m} className="text-right tabular-nums">
                              {series.data!.series[m][i]}
                            </TD>
                          ))}
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              ) : null}
            </CardContent>
          </Card>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Campaigns</CardTitle>
                <CardDescription>Top 10 by messages sent in the range</CardDescription>
              </CardHeader>
              <CardContent>
                {o.campaigns.length ? (
                  <Table>
                    <THead>
                      <TR>
                        <TH>Campaign</TH>
                        <TH className="text-right">Sent</TH>
                        <TH className="text-right">Opened</TH>
                        <TH className="text-right">Replied</TH>
                        <TH className="text-right">Bounced</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {o.campaigns.map((c) => (
                        <TR key={c.id}>
                          <TD>
                            <Link className="text-primary hover:underline" href={`/campaigns/${c.id}`}>
                              {c.name}
                            </Link>{' '}
                            <span className="text-xs text-muted-foreground">{c.channel === 'email' ? 'Email' : 'WhatsApp'}</span>
                          </TD>
                          <TD className="text-right tabular-nums">{c.sent}</TD>
                          <TD className="text-right tabular-nums">{c.channel === 'email' ? c.opened : '—'}</TD>
                          <TD className="text-right tabular-nums">{c.replied}</TD>
                          <TD className="text-right tabular-nums">{c.channel === 'email' ? c.bounced : '—'}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                ) : (
                  <p className="text-sm text-muted-foreground">No messages sent in this range.</p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Automation</CardTitle>
                <CardDescription>
                  {o.automation.runs} runs: {o.automation.done} done, {o.automation.skipped} skipped, {o.automation.failed + o.automation.dead} failed
                </CardDescription>
              </CardHeader>
              <CardContent className="text-sm">
                {o.automation.skipReasons.length ? <div className="mb-1 text-xs font-medium text-muted-foreground">Why runs were skipped</div> : null}
                {o.automation.skipReasons.map((s) => (
                  <div key={s.reason} className="flex justify-between gap-3 border-b py-1 last:border-0">
                    <span className="text-muted-foreground">{s.reason}</span>
                    <span className="tabular-nums">{s.count}</span>
                  </div>
                ))}
                {o.automation.dead ? (
                  <Link className="mt-2 inline-block text-primary hover:underline" href="/automation?tab=runs&status=dead">
                    {o.automation.dead} failed runs need a look
                  </Link>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </>
  );
}
