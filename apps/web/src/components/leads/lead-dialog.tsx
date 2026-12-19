'use client';

import * as React from 'react';
import { EDITABLE_COMPANY_STATUSES, LAWFUL_BASES, type IndustryItem, type LeadDetail } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { ConfidenceBadge, StatusBadge, statusLabel } from './badges';

const FIELD_LABELS: Record<string, string> = { name: 'name', website: 'website', email: 'email', phoneE164: 'phone', city: 'city', country: 'country' };
const LAWFUL_LABELS: Record<string, string> = { legitimate_interest: 'Legitimate interest', consent: 'Consent', contract: 'Contract' };

export function LeadDialog({
  id,
  industries,
  onClose,
  onChanged,
}: {
  id: string | null;
  industries: IndustryItem[];
  onClose: () => void;
  onChanged: (text: string) => void;
}) {
  const { can } = useSession();
  const [lead, setLead] = React.useState<LeadDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [industryId, setIndustryId] = React.useState('');

  React.useEffect(() => {
    setLead(null);
    setError(null);
    if (!id) return;
    api<LeadDetail>(`/leads/${id}`)
      .then((l) => {
        setLead(l);
        setIndustryId(l.industry?.id ?? '');
      })
      .catch((err) => setError(errorMessage(err)));
  }, [id]);

  const editable = can('leads:update');
  const statusEditable = lead && (EDITABLE_COMPANY_STATUSES as readonly string[]).includes(lead.status);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!lead) return;
    const f = new FormData(e.currentTarget);
    const str = (k: string) => String(f.get(k) ?? '').trim();
    const orNull = (v: string) => (v ? v : null);
    const next: Record<string, unknown> = {
      name: str('name'),
      website: orNull(str('website')),
      email: orNull(str('email').toLowerCase()),
      phone: orNull(str('phone')),
      city: orNull(str('city')),
      country: orNull(str('country').toUpperCase()),
      lawfulBasis: str('lawfulBasis'),
      ...(statusEditable ? { status: str('status') } : {}),
    };
    const current: Record<string, unknown> = {
      name: lead.name,
      website: lead.website,
      email: lead.email,
      phone: lead.phone,
      city: lead.city,
      country: lead.country,
      lawfulBasis: lead.lawfulBasis,
      status: lead.status,
    };
    const changes = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== current[k]));
    if (!Object.keys(changes).length) return onClose();
    setBusy(true);
    setError(null);
    try {
      const updated = await api<LeadDetail>(`/leads/${lead.id}`, { method: 'PATCH', json: changes });
      setLead(updated);
      onChanged(`${updated.name} saved.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function recategorise() {
    if (!lead) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api<LeadDetail>(`/leads/${lead.id}/recategorise`, { method: 'POST', json: { industryId: industryId || null } });
      setLead(updated);
      onChanged(updated.industry ? `${updated.name} is now ${updated.industry.name}.` : `${updated.name} sent to the review queue.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!lead || !confirm(`Delete ${lead.name} and its contacts? This can't be undone.`)) return;
    try {
      await api(`/leads/${lead.id}`, { method: 'DELETE' });
      onChanged(`${lead.name} deleted.`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Dialog open={!!id} onClose={onClose} title={lead?.name ?? 'Lead'} className="max-h-[90vh] max-w-3xl overflow-y-auto">
      {error ? (
        <Alert variant="error" className="mb-4">
          {error}
        </Alert>
      ) : null}
      {!lead ? (
        !error && <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <div className="grid gap-6 md:grid-cols-[1fr_16rem]">
          <form key={lead.id + lead.name + lead.status} className="grid gap-3" onSubmit={save} aria-label="Edit lead">
            <fieldset disabled={!editable || busy} className="grid gap-3">
              <Field label="Name" htmlFor="l-name">
                <Input id="l-name" name="name" defaultValue={lead.name} required maxLength={300} />
              </Field>
              <Field label="Website" htmlFor="l-website">
                <Input id="l-website" name="website" type="url" defaultValue={lead.website ?? ''} placeholder="https://" />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Email" htmlFor="l-email">
                  <Input id="l-email" name="email" type="email" defaultValue={lead.email ?? ''} />
                </Field>
                <Field label="Phone" htmlFor="l-phone" hint="Saved in international form">
                  <Input id="l-phone" name="phone" defaultValue={lead.phone ?? ''} />
                </Field>
                <Field label="City" htmlFor="l-city">
                  <Input id="l-city" name="city" defaultValue={lead.city ?? ''} />
                </Field>
                <Field label="Country code" htmlFor="l-country">
                  <Input id="l-country" name="country" defaultValue={lead.country ?? ''} maxLength={2} className="uppercase" />
                </Field>
                <Field label="Status" htmlFor="l-status">
                  {statusEditable ? (
                    <Select id="l-status" name="status" defaultValue={lead.status}>
                      {EDITABLE_COMPANY_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {statusLabel(s)}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <div className="pt-1.5">
                      <StatusBadge status={lead.status} />
                    </div>
                  )}
                </Field>
                <Field label="Lawful basis" htmlFor="l-basis">
                  <Select id="l-basis" name="lawfulBasis" defaultValue={lead.lawfulBasis}>
                    {LAWFUL_BASES.map((b) => (
                      <option key={b} value={b}>
                        {LAWFUL_LABELS[b] ?? b}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              {lead.editedFields.length ? (
                <p className="text-xs text-muted-foreground">
                  Edited by hand, so new crawls won&apos;t overwrite: {lead.editedFields.map((f) => FIELD_LABELS[f] ?? f).join(', ')}.
                </p>
              ) : null}
            </fieldset>

            <section className="mt-2 grid gap-2 rounded-lg border p-3" aria-label="Industry">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-medium">Industry</span>
                <ConfidenceBadge value={lead.industryConfidence} method={lead.categoryMethod} />
              </div>
              {lead.categoryReason ? <p className="text-xs text-muted-foreground">{lead.categoryReason}</p> : null}
              {lead.reviewReason ? <p className="text-xs text-foreground">In review: {lead.reviewReason}</p> : null}
              <div className="flex gap-2">
                <Select aria-label="Industry" value={industryId} onChange={(e) => setIndustryId(e.target.value)} disabled={!editable || busy}>
                  <option value="">None (send to review)</option>
                  {industries.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </Select>
                {editable ? (
                  <Button variant="outline" onClick={recategorise} disabled={busy || industryId === (lead.industry?.id ?? '')}>
                    Re-categorise
                  </Button>
                ) : null}
              </div>
            </section>

            <div className="mt-2 flex justify-between gap-2">
              {can('leads:delete') ? (
                <Button variant="ghost" className="text-destructive" onClick={remove}>
                  Delete lead
                </Button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <Button variant="outline" onClick={onClose}>
                  Close
                </Button>
                {editable ? (
                  <Button type="submit" disabled={busy}>
                    {busy ? 'Saving…' : 'Save'}
                  </Button>
                ) : null}
              </div>
            </div>
          </form>

          <aside className="grid content-start gap-4 text-sm">
            <section aria-label="Where this lead came from">
              <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Provenance</h3>
              <dl className="grid gap-1">
                <Row label="Source">{lead.source?.name ?? '—'}</Row>
                <Row label="Collected from">
                  {lead.sourceUrl?.startsWith('http') ? (
                    <a href={lead.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-primary hover:underline">
                      {lead.sourceUrl}
                    </a>
                  ) : (
                    <span className="break-all">{lead.sourceUrl ?? '—'}</span>
                  )}
                </Row>
                <Row label="Collected">{new Date(lead.collectedAt).toLocaleString()}</Row>
                <Row label="Last seen">{lead.lastSeenAt ? new Date(lead.lastSeenAt).toLocaleString() : '—'}</Row>
                <Row label="Kept until">{lead.retentionUntil ? new Date(lead.retentionUntil).toLocaleDateString() : '—'}</Row>
                {lead.placeId ? <Row label="Google place ID">{lead.placeId}</Row> : null}
              </dl>
            </section>
            <section aria-label="Contacts">
              <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Contacts</h3>
              {lead.contacts.length ? (
                <ul className="grid gap-2">
                  {lead.contacts.map((c) => (
                    <li key={c.id}>
                      <div className="font-medium">{c.name ?? 'Unnamed'}</div>
                      <div className="text-xs text-muted-foreground">{[c.role, c.email, c.phone].filter(Boolean).join(' · ')}</div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">None yet.</p>
              )}
            </section>
          </aside>
        </div>
      )}
    </Dialog>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
