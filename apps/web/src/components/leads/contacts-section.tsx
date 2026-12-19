'use client';

import * as React from 'react';
import { Pencil, Plus } from 'lucide-react';
import type { LeadContact, LeadDetail } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';

const CONSENT_LABEL = { unknown: 'no answer', opted_in: 'opted in', opted_out: 'opted out' } as const;
const variant = (s: LeadContact['optInStatus']) => (s === 'opted_in' ? 'success' : s === 'opted_out' ? 'destructive' : 'secondary');

/** People at the company, with their consent per channel. An opt-in always says where it came from. */
export function ContactsSection({ lead, editable, onUpdated }: { lead: LeadDetail; editable: boolean; onUpdated: (l: LeadDetail) => void }) {
  const [editing, setEditing] = React.useState<LeadContact | 'new' | null>(null);
  return (
    <section aria-label="Contacts">
      <div className="mb-1 flex items-center justify-between">
        <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Contacts</h3>
        {editable && !editing ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing('new')} aria-label="Add contact">
            <Plus />
          </Button>
        ) : null}
      </div>
      {lead.contacts.length ? (
        <ul className="grid gap-3">
          {lead.contacts.map((c) =>
            editing !== 'new' && editing?.id === c.id ? (
              <li key={c.id}>
                <ContactForm leadId={lead.id} contact={c} onDone={(l) => (setEditing(null), l && onUpdated(l))} />
              </li>
            ) : (
              <li key={c.id} data-testid="contact">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{c.name ?? 'Unnamed'}</span>
                  {editable && !editing ? (
                    <Button size="sm" variant="ghost" onClick={() => setEditing(c)} aria-label={`Edit ${c.name ?? 'contact'}`}>
                      <Pencil />
                    </Button>
                  ) : null}
                </div>
                <div className="text-xs text-muted-foreground">{[c.role, c.email, c.phone].filter(Boolean).join(' · ')}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  <Badge variant={variant(c.optInStatus)} title={c.optInSource ?? undefined}>
                    Email: {CONSENT_LABEL[c.optInStatus]}
                  </Badge>
                  <Badge variant={variant(c.waOptInStatus)} title={c.waOptInSource ?? undefined}>
                    WhatsApp: {CONSENT_LABEL[c.waOptInStatus]}
                  </Badge>
                </div>
              </li>
            ),
          )}
        </ul>
      ) : editing !== 'new' ? (
        <p className="text-muted-foreground">None yet.</p>
      ) : null}
      {editing === 'new' ? <ContactForm leadId={lead.id} contact={null} onDone={(l) => (setEditing(null), l && onUpdated(l))} /> : null}
    </section>
  );
}

function ContactForm({ leadId, contact, onDone }: { leadId: string; contact: LeadContact | null; onDone: (l: LeadDetail | null) => void }) {
  const [f, setF] = React.useState({
    name: contact?.name ?? '',
    role: contact?.role ?? '',
    email: contact?.email ?? '',
    phoneE164: contact?.phone ?? '',
    optInStatus: contact?.optInStatus ?? 'unknown',
    optInSource: contact?.optInSource ?? '',
    waOptInStatus: contact?.waOptInStatus ?? 'unknown',
    waOptInSource: contact?.waOptInSource ?? '',
  });
  const [error, setError] = React.useState<string | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    setError(null);
    const body = {
      name: f.name || null,
      role: f.role || null,
      email: f.email || null,
      phoneE164: f.phoneE164 || null,
      optInStatus: f.optInStatus,
      optInSource: f.optInSource || null,
      waOptInStatus: f.waOptInStatus,
      waOptInSource: f.waOptInSource || null,
    };
    try {
      onDone(
        contact
          ? await api<LeadDetail>(`/contacts/${contact.id}`, { method: 'PATCH', json: body })
          : await api<LeadDetail>(`/leads/${leadId}/contacts`, { method: 'POST', json: body }),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  // A <div>, not a <form>: this sits inside the lead's own form.
  return (
    <div className="grid gap-2 rounded-md border p-2" data-testid="contact-form" onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && save(e)}>
      {error ? <Alert variant="error">{error}</Alert> : null}
      <Input aria-label="Contact name" placeholder="Name" value={f.name} onChange={(e) => set('name', e.target.value)} />
      <Input aria-label="Contact role" placeholder="Role" value={f.role} onChange={(e) => set('role', e.target.value)} />
      <Input aria-label="Contact email" placeholder="Email" type="email" value={f.email} onChange={(e) => set('email', e.target.value)} />
      <Input aria-label="Contact phone" placeholder="+923001234567" value={f.phoneE164} onChange={(e) => set('phoneE164', e.target.value)} />
      <Field label="Email consent" htmlFor="ct-optin">
        <Select id="ct-optin" value={f.optInStatus} onChange={(e) => set('optInStatus', e.target.value)}>
          <option value="unknown">No answer</option>
          <option value="opted_in">Opted in</option>
          <option value="opted_out">Opted out</option>
        </Select>
      </Field>
      {f.optInStatus === 'opted_in' ? <Input aria-label="How they opted in to email" placeholder="How? e.g. signed up at trade fair, 3 May" value={f.optInSource} onChange={(e) => set('optInSource', e.target.value)} /> : null}
      <Field label="WhatsApp consent" htmlFor="ct-waoptin">
        <Select id="ct-waoptin" value={f.waOptInStatus} onChange={(e) => set('waOptInStatus', e.target.value)}>
          <option value="unknown">No answer</option>
          <option value="opted_in">Opted in</option>
          <option value="opted_out">Opted out</option>
        </Select>
      </Field>
      {f.waOptInStatus === 'opted_in' ? <Input aria-label="How they opted in to WhatsApp" placeholder="How? e.g. ticked the WhatsApp box on our form" value={f.waOptInSource} onChange={(e) => set('waOptInSource', e.target.value)} /> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => onDone(null)}>
          Cancel
        </Button>
        <Button size="sm" onClick={save}>
          Save contact
        </Button>
      </div>
    </div>
  );
}
