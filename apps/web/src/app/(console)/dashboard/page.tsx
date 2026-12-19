'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, Circle } from 'lucide-react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { PageHeader } from '@/components/page';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Kpi, percent } from '@/components/analytics/charts';
import type { AnalyticsOverview } from '@leadpilot/shared';

const PHASES = [
  { n: 1, name: 'Foundation', scope: 'Auth, 2FA, RBAC, audit, admin shell', done: true },
  { n: 2, name: 'Extraction + DB', scope: 'Connectors, categorisation, dedupe, lead table', done: true },
  { n: 3, name: 'Email + WhatsApp', scope: 'Adapters, templates, campaigns, tracking, suppression', done: true },
  { n: 4, name: 'CRO + CRM', scope: 'AI agent, scoring, inbox, handover', done: true },
  { n: 5, name: 'Automation + Analytics', scope: 'Rule engine, triggers, dashboards', done: true },
  { n: 6, name: 'Hardening + Launch', scope: 'Load test, backups, WAF, deploy', done: false },
];

export default function DashboardPage() {
  const { me, can } = useSession();
  const [dryRun, setDryRun] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    api<{ dryRun: boolean }>('/health/ready')
      .then((h) => setDryRun(h.dryRun))
      .catch(() => setDryRun(null));
  }, []);
  const [stats, setStats] = React.useState<AnalyticsOverview | null>(null);
  const canStats = can('analytics:read');
  React.useEffect(() => {
    if (!canStats) return;
    const day = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    const to = new Date();
    api<AnalyticsOverview>(`/analytics/overview?from=${day(new Date(to.getTime() - 6 * 86_400_000))}&to=${day(to)}`)
      .then(setStats)
      .catch(() => setStats(null));
  }, [canStats]);
  return (
    <>
      <PageHeader title={`Welcome, ${me.name.split(' ')[0]}`} description="LeadPilot admin console" />

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>Your role</CardDescription>
            <CardTitle className="text-xl">{me.role.name}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">{me.permissions.length} permissions</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Two-step verification</CardDescription>
            <CardTitle className="text-xl">{me.twofaEnabled ? 'On' : 'Off'}</CardTitle>
          </CardHeader>
          <CardContent>
            <Link href="/account" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
              Manage <ArrowRight className="size-3.5" />
            </Link>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Sending mode</CardDescription>
            <CardTitle className="text-xl">{dryRun === null ? '—' : dryRun ? 'Dry run' : 'Live'}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {dryRun === false ? 'Real email and WhatsApp messages will be sent.' : 'No real email or WhatsApp is sent in this environment.'}
          </CardContent>
        </Card>
      </div>

      {stats ? (
        <section className="mt-6" data-testid="dashboard-kpis">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="text-sm font-semibold">Last 7 days</h2>
            <Link href="/analytics" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
              Analytics <ArrowRight className="size-3.5" />
            </Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Kpi label="New leads" value={stats.funnel[0]!.count.toLocaleString()} />
            <Kpi label="Messages sent" value={(stats.email.sent + stats.whatsapp.sent).toLocaleString()} hint={`${stats.email.sent} email · ${stats.whatsapp.sent} WhatsApp`} />
            <Kpi label="Reply rate (email)" value={percent(stats.email.replied)} />
            <Kpi label="Handed to sales" value={stats.cro.handovers.toLocaleString()} hint={`qualification rate ${percent(stats.cro.qualificationRate)}`} />
          </div>
        </section>
      ) : null}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Build progress</CardTitle>
          <CardDescription>Pages from later phases show a placeholder until they ship.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2">
            {PHASES.map((p) => (
              <li key={p.n} className="flex items-center gap-3 text-sm">
                {p.done ? <CheckCircle2 className="size-4 text-success" /> : <Circle className="size-4 text-muted-foreground" />}
                <span className="w-44 font-medium">
                  P{p.n}: {p.name}
                </span>
                <span className="flex-1 text-muted-foreground">{p.scope}</span>
                {p.done ? <Badge variant="success">Done</Badge> : null}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {can('audit:read') ? (
        <p className="mt-6 text-sm text-muted-foreground">
          Every change is recorded in the{' '}
          <Link href="/security/audit" className="text-primary hover:underline">
            audit log
          </Link>
          .
        </p>
      ) : null}
    </>
  );
}
