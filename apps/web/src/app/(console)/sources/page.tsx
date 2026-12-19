'use client';

import * as React from 'react';
import { Pause, Pencil, Play, Plus, RotateCcw, Square, Unlock } from 'lucide-react';
import type { ConnectorKind, JobItem, JobQuery, JobStats, SourceItem } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { Can, useSession } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

const CONNECTOR_LABELS: Record<ConnectorKind, string> = {
  places_discovery: 'Google Places discovery + company websites',
  directory_crawler: 'Directory crawler',
  provider_api: 'Licensed provider API',
  manual: 'Manual / import',
};
const RUNNABLE: ConnectorKind[] = ['places_discovery', 'directory_crawler'];
const ACTIVE_JOB = new Set(['queued', 'running']);
const POLL_MS = 3000;

type Notice = { kind: 'success' | 'error'; text: string } | null;

export default function SourcesPage() {
  return (
    <RequirePage permission="sources:read">
      <Sources />
    </RequirePage>
  );
}

function Sources() {
  const { can } = useSession();
  const sources = useApi<SourceItem[]>('/sources');
  const jobs = useApi<JobItem[]>('/extraction-jobs?limit=50');
  const [notice, setNotice] = React.useState<Notice>(null);
  const [running, setRunning] = React.useState<SourceItem | null>(null);
  const [editing, setEditing] = React.useState<SourceItem | 'new' | null>(null);

  const anyActive = jobs.data?.some((j) => ACTIVE_JOB.has(j.status)) ?? false;
  const { reload: reloadJobs } = jobs;
  const { reload: reloadSources } = sources;
  React.useEffect(() => {
    if (!anyActive) return;
    const t = setInterval(() => {
      reloadJobs();
      reloadSources();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [anyActive, reloadJobs, reloadSources]);

  async function act(path: string, done: string) {
    try {
      await api(path, { method: 'POST' });
      setNotice({ kind: 'success', text: done });
      sources.reload();
      jobs.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  async function setStatus(s: SourceItem, status: 'active' | 'paused') {
    try {
      await api(`/sources/${s.id}`, { method: 'PATCH', json: { status } });
      setNotice({ kind: 'success', text: `${s.name} ${status === 'active' ? 'resumed' : 'paused'}.` });
      sources.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  return (
    <>
      <PageHeader
        title="Sources & jobs"
        description="Where leads come from. Crawlers obey robots.txt, wait between requests, name themselves, and stop at CAPTCHAs: a blocked source waits for you here."
        actions={
          <Can permission="sources:manage">
            <Button onClick={() => setEditing('new')}>
              <Plus /> New source
            </Button>
          </Can>
        }
      />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      {sources.error ? <Alert variant="error">{sources.error}</Alert> : null}

      <div className="mb-8 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {sources.data?.map((s) => (
          <Card key={s.id} data-testid="source-card">
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <CardTitle className="truncate">{s.name}</CardTitle>
                  <CardDescription>{CONNECTOR_LABELS[s.connector]}</CardDescription>
                </div>
                <Badge variant={s.status === 'active' ? 'success' : s.status === 'blocked' ? 'destructive' : 'secondary'}>{s.status}</Badge>
              </div>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              {s.status === 'blocked' ? (
                <Alert variant="error">
                  <div className="font-medium">Blocked {s.blockedAt ? new Date(s.blockedAt).toLocaleString() : ''}</div>
                  <div>{s.blockedReason}</div>
                  <div className="mt-1 text-xs">LeadPilot never tries to get past a block. Switch to a licensed provider, or unblock once the site owner allows access.</div>
                </Alert>
              ) : null}
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                <dt className="text-muted-foreground">Leads</dt>
                <dd>{s.leadCount}</dd>
                <dt className="text-muted-foreground">Schedule (UTC)</dt>
                <dd>{s.schedule ?? 'Manual'}</dd>
                <dt className="text-muted-foreground">Default query</dt>
                <dd className="truncate">{s.defaultQuery ? describeQuery(s.defaultQuery) : '—'}</dd>
                <dt className="text-muted-foreground">Last run</dt>
                <dd>{s.lastRunAt ? new Date(s.lastRunAt).toLocaleString() : 'Never'}</dd>
              </dl>
              {can('sources:manage') ? (
                <div className="flex flex-wrap gap-2">
                  {RUNNABLE.includes(s.connector) && s.status !== 'blocked' ? (
                    <Button size="sm" onClick={() => setRunning(s)}>
                      <Play /> Run job
                    </Button>
                  ) : null}
                  {s.status === 'active' ? (
                    <Button size="sm" variant="outline" onClick={() => setStatus(s, 'paused')}>
                      <Pause /> Pause
                    </Button>
                  ) : null}
                  {s.status === 'paused' ? (
                    <Button size="sm" variant="outline" onClick={() => setStatus(s, 'active')}>
                      <Play /> Resume schedule
                    </Button>
                  ) : null}
                  {s.status === 'blocked' ? (
                    <Button size="sm" variant="outline" onClick={() => confirm(`Unblock ${s.name}? Only do this if the site owner allows crawling.`) && act(`/sources/${s.id}/unblock`, `${s.name} unblocked and paused.`)}>
                      <Unlock /> Unblock
                    </Button>
                  ) : null}
                  {s.connector !== 'manual' ? (
                    <Button size="sm" variant="ghost" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
                      <Pencil />
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>
        ))}
      </div>

      <h2 className="mb-3 text-lg font-semibold">Extraction jobs</h2>
      {jobs.error ? <Alert variant="error">{jobs.error}</Alert> : null}
      <div className="rounded-xl border bg-card">
        <Table>
          <THead>
            <TR>
              <TH>Source</TH>
              <TH>Query</TH>
              <TH>Status</TH>
              <TH>Results</TH>
              <TH>Started</TH>
              <TH className="w-24" />
            </TR>
          </THead>
          <TBody>
            {jobs.data?.map((j) => (
              <TR key={j.id} data-testid="job-row">
                <TD className="font-medium">{j.sourceName}</TD>
                <TD className="text-sm">{describeQuery(j.query)}</TD>
                <TD>
                  <JobStatus job={j} />
                </TD>
                <TD className="text-xs">
                  <JobStatsLine stats={j.stats} />
                  {j.error ? <div className="mt-1 text-destructive">{j.error}</div> : null}
                </TD>
                <TD className="text-sm text-muted-foreground">
                  {new Date(j.startedAt ?? j.createdAt).toLocaleString()}
                  {j.createdByName ? <div className="text-xs">by {j.createdByName}</div> : <div className="text-xs">scheduled</div>}
                </TD>
                <TD>
                  <Can permission="sources:manage">
                    {ACTIVE_JOB.has(j.status) ? (
                      <Button size="sm" variant="ghost" onClick={() => act(`/extraction-jobs/${j.id}/cancel`, 'Job cancelled.')}>
                        <Square /> Cancel
                      </Button>
                    ) : j.status === 'failed' || j.status === 'cancelled' ? (
                      <Button size="sm" variant="ghost" onClick={() => act(`/extraction-jobs/${j.id}/retry`, 'Job queued again. It resumes where it stopped.')}>
                        <RotateCcw /> Retry
                      </Button>
                    ) : null}
                  </Can>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {jobs.data?.length === 0 ? <Empty>No jobs yet. Run one from a source above.</Empty> : null}
      </div>

      <RunJobDialog
        source={running}
        onClose={() => setRunning(null)}
        onStarted={() => {
          setRunning(null);
          setNotice({ kind: 'success', text: 'Job queued. Progress shows below.' });
          jobs.reload();
          sources.reload();
        }}
      />
      <SourceDialog
        source={editing}
        onClose={() => setEditing(null)}
        onSaved={(name) => {
          setEditing(null);
          setNotice({ kind: 'success', text: `${name} saved.` });
          sources.reload();
        }}
      />
    </>
  );
}

function describeQuery(q: JobQuery): string {
  return [q.text, q.city, q.country].filter(Boolean).join(' · ') + ` (max ${q.maxResults})`;
}

function JobStatus({ job }: { job: JobItem }) {
  const variant = job.status === 'succeeded' ? 'success' : job.status === 'failed' ? 'destructive' : job.status === 'cancelled' ? 'secondary' : 'default';
  return <Badge variant={variant}>{job.status === 'running' ? 'running…' : job.status}</Badge>;
}

const STAT_LABELS: [keyof JobStats, string][] = [
  ['discovered', 'found'],
  ['created', 'new'],
  ['updated', 'updated'],
  ['unchanged', 'unchanged'],
  ['review', 'to review'],
  ['skippedKnown', 'seen recently'],
  ['noWebsite', 'no website'],
  ['robotsDisallowed', 'robots.txt'],
  ['captcha', 'CAPTCHA'],
  ['failed', 'failed'],
  ['llmCalls', 'AI calls'],
];

function JobStatsLine({ stats }: { stats: JobStats }) {
  const parts = STAT_LABELS.filter(([k]) => (stats[k] ?? 0) > 0).map(([k, label]) => `${stats[k]} ${label}`);
  return <span>{parts.length ? parts.join(' · ') : '—'}</span>;
}

function QueryFields({ query, prefix, required = true }: { query: JobQuery | null; prefix: string; required?: boolean }) {
  return (
    <>
      <Field label="Search for" htmlFor={`${prefix}-text`} hint="What the companies do, e.g. textile companies">
        <Input id={`${prefix}-text`} name="text" defaultValue={query?.text ?? ''} required={required} minLength={2} maxLength={200} />
      </Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label="City" htmlFor={`${prefix}-city`}>
          <Input id={`${prefix}-city`} name="city" defaultValue={query?.city ?? ''} />
        </Field>
        <Field label="Country code" htmlFor={`${prefix}-country`}>
          <Input id={`${prefix}-country`} name="country" defaultValue={query?.country ?? ''} maxLength={2} className="uppercase" placeholder="PK" />
        </Field>
        <Field label="Max results" htmlFor={`${prefix}-max`}>
          <Input id={`${prefix}-max`} name="maxResults" type="number" min={1} max={60} defaultValue={query?.maxResults ?? 20} />
        </Field>
      </div>
    </>
  );
}

function readQuery(f: FormData): JobQuery {
  const city = String(f.get('city') ?? '').trim();
  const country = String(f.get('country') ?? '').trim().toUpperCase();
  return {
    text: String(f.get('text') ?? '').trim(),
    ...(city ? { city } : {}),
    ...(country ? { country } : {}),
    maxResults: Number(f.get('maxResults') || 20),
  };
}

function RunJobDialog({ source, onClose, onStarted }: { source: SourceItem | null; onClose: () => void; onStarted: () => void }) {
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setError(null), [source]);

  return (
    <Dialog open={!!source} onClose={onClose} title={`Run ${source?.name ?? ''}`} description="Each company's own website is visited politely; what it publishes is what gets saved.">
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!source) return;
          setBusy(true);
          setError(null);
          try {
            await api('/extraction-jobs', { method: 'POST', json: { sourceId: source.id, query: readQuery(new FormData(e.currentTarget)) } });
            onStarted();
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error ? <Alert variant="error">{error}</Alert> : null}
        <QueryFields query={source?.defaultQuery ?? null} prefix="run" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Starting…' : 'Start job'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const DIRECTORY_EXAMPLE = JSON.stringify(
  {
    startUrls: ['https://directory.example/textiles'],
    itemSelector: '.listing',
    nameSelector: '.listing-name',
    websiteSelector: 'a.listing-website',
    phoneSelector: '.listing-phone',
    nextPageSelector: 'a.next',
    maxPages: 3,
  },
  null,
  2,
);

function SourceDialog({ source, onClose, onSaved }: { source: SourceItem | 'new' | null; onClose: () => void; onSaved: (name: string) => void }) {
  const existing = source && source !== 'new' ? source : null;
  const [connector, setConnector] = React.useState<ConnectorKind>('places_discovery');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    setError(null);
    setConnector(existing?.connector ?? 'places_discovery');
  }, [source, existing?.connector]);

  return (
    <Dialog open={!!source} onClose={onClose} title={existing ? `Edit ${existing.name}` : 'New source'} className="max-w-xl">
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          let config: Record<string, unknown> = {};
          if (connector === 'directory_crawler') {
            try {
              config = JSON.parse(String(f.get('config') || '{}'));
            } catch {
              setError('The crawler settings are not valid JSON.');
              return;
            }
          }
          const schedule = String(f.get('schedule') ?? '').trim();
          const query = readQuery(f);
          const body = {
            name: String(f.get('name')).trim(),
            connector,
            ...(String(f.get('baseUrl') ?? '').trim() ? { baseUrl: String(f.get('baseUrl')).trim() } : {}),
            config,
            schedule: schedule || null,
            defaultQuery: query.text ? query : null,
          };
          setBusy(true);
          setError(null);
          try {
            if (existing) await api(`/sources/${existing.id}`, { method: 'PATCH', json: body });
            else await api('/sources', { method: 'POST', json: body });
            onSaved(body.name);
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {error ? <Alert variant="error">{error}</Alert> : null}
        <Field label="Name" htmlFor="s-name">
          <Input id="s-name" name="name" defaultValue={existing?.name} required minLength={2} />
        </Field>
        <Field label="Connector" htmlFor="s-connector">
          <Select id="s-connector" value={connector} onChange={(e) => setConnector(e.target.value as ConnectorKind)} disabled={!!existing}>
            {RUNNABLE.map((c) => (
              <option key={c} value={c}>
                {CONNECTOR_LABELS[c]}
              </option>
            ))}
          </Select>
        </Field>
        {connector === 'directory_crawler' ? (
          <>
            <Alert variant="info">Only add directories whose terms allow crawling. robots.txt is always obeyed, and a CAPTCHA blocks the source.</Alert>
            <Field label="Base URL" htmlFor="s-base">
              <Input id="s-base" name="baseUrl" type="url" defaultValue={existing?.baseUrl ?? ''} />
            </Field>
            <Field label="Crawler settings (JSON)" htmlFor="s-config" hint="CSS selectors for each listing, its name, website and phone, and the next-page link.">
              <textarea
                id="s-config"
                name="config"
                rows={9}
                className="w-full rounded-md border border-input bg-card px-3 py-2 font-mono text-xs"
                defaultValue={existing ? JSON.stringify(existing.config, null, 2) : DIRECTORY_EXAMPLE}
              />
            </Field>
          </>
        ) : null}
        <Field label="Schedule (cron, UTC)" htmlFor="s-schedule" hint="Leave empty to run by hand. Example: 0 3 * * 1 runs Mondays at 03:00.">
          <Input id="s-schedule" name="schedule" defaultValue={existing?.schedule ?? ''} placeholder="0 3 * * 1" />
        </Field>
        <fieldset className="grid gap-3 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">Default query (for scheduled runs)</legend>
          <QueryFields query={existing?.defaultQuery ?? null} prefix="src" required={false} />
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
