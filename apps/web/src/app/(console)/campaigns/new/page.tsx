'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  AUDIENCE_STATUSES,
  type AudiencePreview,
  type CampaignItem,
  type IndustryItem,
  type SendChannel,
  type SendingDomainItem,
  type TemplateItem,
  type WaNumberItem,
} from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { PageHeader, RequirePage } from '@/components/page';
import { DryRunBadge } from '@/components/messaging/common';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/input';

export default function NewCampaignPage() {
  return (
    <RequirePage permission="campaigns:manage">
      <Builder />
    </RequirePage>
  );
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

function Builder() {
  const router = useRouter();
  const industries = useApi<IndustryItem[]>('/industries');
  const templates = useApi<TemplateItem[]>('/templates');
  const domains = useApi<SendingDomainItem[]>('/channels/domains');
  const numbers = useApi<WaNumberItem[]>('/channels/whatsapp-numbers');

  const [channel, setChannel] = React.useState<SendChannel>('email');
  const [name, setName] = React.useState('');
  const [templateId, setTemplateId] = React.useState('');
  const [industryIds, setIndustryIds] = React.useState<string[]>([]);
  const [countries, setCountries] = React.useState('');
  const [cities, setCities] = React.useState('');
  const [statuses, setStatuses] = React.useState<string[]>(['new', 'active']);
  const [minConfidence, setMinConfidence] = React.useState('0.5');
  const [excludeDays, setExcludeDays] = React.useState('30');
  const [startAt, setStartAt] = React.useState('');
  const [timezone, setTimezone] = React.useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [useWindow, setUseWindow] = React.useState(true);
  const [days, setDays] = React.useState<number[]>([1, 2, 3, 4, 5]);
  const [startHour, setStartHour] = React.useState('9');
  const [endHour, setEndHour] = React.useState('17');
  const [perMinute, setPerMinute] = React.useState('5');
  const [perDay, setPerDay] = React.useState('100');
  const [domainId, setDomainId] = React.useState('');
  const [numberId, setNumberId] = React.useState('');
  const [preview, setPreview] = React.useState<AudiencePreview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const usable = templates.data?.filter((t) => t.channel === channel && t.active) ?? [];
  React.useEffect(() => {
    setTemplateId('');
    setPreview(null);
  }, [channel]);

  const audience = () => ({
    industryIds,
    countries: list(countries).map((c) => c.toUpperCase()),
    cities: list(cities),
    statuses,
    minConfidence: Number(minConfidence) || 0,
    excludeContactedDays: Number(excludeDays) || 0,
  });

  async function runPreview() {
    setError(null);
    try {
      setPreview(
        await api<AudiencePreview>('/campaigns/audience-preview', {
          method: 'POST',
          json: { channel, templateId, audience: audience(), sendingDomainId: domainId || null, waNumberId: numberId || null },
        }),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const c = await api<CampaignItem>('/campaigns', {
        method: 'POST',
        json: {
          name,
          channel,
          templateId,
          audience: audience(),
          startAt: startAt ? new Date(startAt).toISOString() : null,
          timezone,
          sendWindow: useWindow ? { days, startHour: Number(startHour), endHour: Number(endHour) } : null,
          throttle: { perMinute: Number(perMinute), perDay: Number(perDay) },
          sendingDomainId: channel === 'email' ? domainId || null : null,
          waNumberId: channel === 'whatsapp' ? numberId || null : null,
        },
      });
      router.push(`/campaigns/${c.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const toggle = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

  return (
    <>
      <PageHeader title="New campaign" description="Saved as a draft. You launch it from the next page, after checking the numbers." actions={<DryRunBadge />} />
      <form onSubmit={save} className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="grid gap-6">
          {error ? <Alert variant="error">{error}</Alert> : null}
          <Card>
            <CardHeader>
              <CardTitle>Message</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Name" htmlFor="c-name">
                <Input id="c-name" required value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Channel" htmlFor="c-channel" hint={channel === 'whatsapp' ? 'Only contacts who opted in to WhatsApp will get it.' : undefined}>
                <Select id="c-channel" value={channel} onChange={(e) => setChannel(e.target.value as SendChannel)}>
                  <option value="email">Email</option>
                  <option value="whatsapp">WhatsApp</option>
                </Select>
              </Field>
              <Field label="Template" htmlFor="c-template">
                <Select id="c-template" required value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                  <option value="">Choose…</option>
                  {usable.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.channel === 'whatsapp' && t.waStatus !== 'approved' ? ' (not approved)' : ''}
                    </option>
                  ))}
                </Select>
              </Field>
              {channel === 'email' ? (
                <Field label="Sending domain" htmlFor="c-domain" hint="Empty: the default from Sending settings">
                  <Select id="c-domain" value={domainId} onChange={(e) => setDomainId(e.target.value)}>
                    <option value="">Default</option>
                    {domains.data?.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.domain}
                        {d.verified ? '' : ' (DNS not verified)'}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                <Field label="WhatsApp number" htmlFor="c-number" hint="Empty: the default from Sending settings">
                  <Select id="c-number" value={numberId} onChange={(e) => setNumberId(e.target.value)}>
                    <option value="">Default</option>
                    {numbers.data?.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.displayNumber} ({n.qualityRating})
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Audience</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm font-medium">Industries (none ticked: all)</legend>
                <div className="flex flex-wrap gap-3 text-sm">
                  {industries.data?.map((i) => (
                    <label key={i.id} className="flex items-center gap-1.5">
                      <input type="checkbox" checked={industryIds.includes(i.id)} onChange={() => setIndustryIds((x) => toggle(x, i.id))} />
                      {i.name}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Countries" htmlFor="c-countries" hint="Two-letter codes, comma separated. Empty: all.">
                  <Input id="c-countries" placeholder="PK, GB" value={countries} onChange={(e) => setCountries(e.target.value)} />
                </Field>
                <Field label="Cities" htmlFor="c-cities" hint="Comma separated. Empty: all.">
                  <Input id="c-cities" placeholder="Karachi, Lahore" value={cities} onChange={(e) => setCities(e.target.value)} />
                </Field>
                <Field label="Minimum category confidence" htmlFor="c-conf">
                  <Input id="c-conf" type="number" min={0} max={1} step={0.05} value={minConfidence} onChange={(e) => setMinConfidence(e.target.value)} />
                </Field>
                <Field label="Skip anyone contacted on this channel in the last … days" htmlFor="c-exclude">
                  <Input id="c-exclude" type="number" min={0} max={365} value={excludeDays} onChange={(e) => setExcludeDays(e.target.value)} />
                </Field>
              </div>
              <fieldset className="flex flex-wrap gap-3 text-sm">
                <legend className="mb-1 text-sm font-medium">Lead statuses</legend>
                {AUDIENCE_STATUSES.map((s) => (
                  <label key={s} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={statuses.includes(s)} onChange={() => setStatuses((x) => toggle(x, s))} />
                    {s}
                  </label>
                ))}
              </fieldset>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Schedule and pace</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label="Start" htmlFor="c-start" hint="Empty: as soon as you launch">
                <Input id="c-start" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
              </Field>
              <Field label="Time zone" htmlFor="c-tz">
                <Input id="c-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} />
              </Field>
              <Field label="Per minute (max)" htmlFor="c-pm">
                <Input id="c-pm" type="number" min={1} max={60} value={perMinute} onChange={(e) => setPerMinute(e.target.value)} />
              </Field>
              <Field label="Per day (max)" htmlFor="c-pd" hint="The domain or number’s own caps also apply.">
                <Input id="c-pd" type="number" min={1} max={10000} value={perDay} onChange={(e) => setPerDay(e.target.value)} />
              </Field>
              <div className="sm:col-span-2 grid gap-2 text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={useWindow} onChange={(e) => setUseWindow(e.target.checked)} />
                  Only send in business hours (in the time zone above)
                </label>
                {useWindow ? (
                  <div className="flex flex-wrap items-center gap-3">
                    {DAYS.map((d, i) => (
                      <label key={d} className="flex items-center gap-1">
                        <input type="checkbox" checked={days.includes(i + 1)} onChange={() => setDays((x) => toggle(x, i + 1).sort())} />
                        {d}
                      </label>
                    ))}
                    <Input aria-label="From hour" className="w-20" type="number" min={0} max={23} value={startHour} onChange={(e) => setStartHour(e.target.value)} />
                    <span>to</span>
                    <Input aria-label="To hour" className="w-20" type="number" min={1} max={24} value={endHour} onChange={(e) => setEndHour(e.target.value)} />
                  </div>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </div>
        <div className="grid content-start gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Who gets it</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              <Button variant="outline" disabled={!templateId} onClick={runPreview}>
                Check audience
              </Button>
              {preview ? <PreviewSummary preview={preview} /> : <p className="text-muted-foreground">Choose a template, then check who this would reach.</p>}
              <Button type="submit" disabled={busy || !templateId}>
                Save draft
              </Button>
            </CardContent>
          </Card>
        </div>
      </form>
    </>
  );
}

function PreviewSummary({ preview }: { preview: AudiencePreview }) {
  return (
    <div className="grid gap-3" data-testid="audience-preview">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Companies</dt>
        <dd>{preview.companies}</dd>
        <dt className="font-medium">Will be sent</dt>
        <dd className="font-medium" data-testid="will-send">
          {preview.willSend}
        </dd>
        <dt className="text-muted-foreground">Opted out</dt>
        <dd>{preview.skipped.suppressed}</dd>
        <dt className="text-muted-foreground">No consent</dt>
        <dd>{preview.skipped.noConsent}</dd>
        <dt className="text-muted-foreground">No address</dt>
        <dd>{preview.skipped.noAddress}</dd>
        <dt className="text-muted-foreground">Contacted recently</dt>
        <dd>{preview.skipped.recentlyContacted}</dd>
      </dl>
      {preview.warnings.map((w) => (
        <Alert key={w}>{w}</Alert>
      ))}
      {preview.sample ? (
        <details>
          <summary className="cursor-pointer text-primary">Sample message{preview.sample.sample ? ` for ${preview.sample.sample.companyName}` : ''}</summary>
          {preview.sample.subject ? <div className="mt-2 font-medium">{preview.sample.subject}</div> : null}
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/30 p-2 font-sans text-xs">{preview.sample.text}</pre>
        </details>
      ) : null}
    </div>
  );
}
