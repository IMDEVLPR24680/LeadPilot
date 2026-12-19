'use client';

import * as React from 'react';
import { Eye, Pencil, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import { TEMPLATE_VARIABLES, type IndustryItem, type SendChannel, type TemplateItem, type TemplatePreview } from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { Can, useSession } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { ChannelBadge, DryRunBadge, type Notice } from '@/components/messaging/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

export default function TemplatesPage() {
  return (
    <RequirePage permission="templates:read">
      <Templates />
    </RequirePage>
  );
}

const WA_STATUS_VARIANT = { approved: 'success', pending: 'warning', rejected: 'destructive', paused: 'destructive', disabled: 'destructive' } as const;

function Templates() {
  const { can } = useSession();
  const [channel, setChannel] = React.useState<SendChannel | ''>('');
  const list = useApi<TemplateItem[]>(`/templates${channel ? `?channel=${channel}` : ''}`);
  const [editing, setEditing] = React.useState<TemplateItem | 'new' | null>(null);
  const [previewing, setPreviewing] = React.useState<TemplateItem | null>(null);
  const [notice, setNotice] = React.useState<Notice>(null);

  async function run(fn: () => Promise<unknown>, done: string) {
    try {
      await fn();
      setNotice({ kind: 'success', text: done });
      list.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  return (
    <>
      <PageHeader
        title="Templates"
        description="Email templates per industry, and WhatsApp templates that Meta must approve before use. Text in [edit: …] must be replaced before a real send."
        actions={
          <>
            <DryRunBadge />
            <Can permission="templates:manage">
              <Button variant="outline" onClick={() => run(() => api('/templates/sync', { method: 'POST' }), 'WhatsApp template statuses updated from Meta.')}>
                <RefreshCw /> Sync WhatsApp
              </Button>
              <Button onClick={() => setEditing('new')}>
                <Plus /> New template
              </Button>
            </Can>
          </>
        }
      />
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      {list.error ? <Alert variant="error">{list.error}</Alert> : null}
      <div className="mb-3 flex gap-2">
        {(['', 'email', 'whatsapp'] as const).map((c) => (
          <Button key={c || 'all'} size="sm" variant={channel === c ? 'default' : 'outline'} onClick={() => setChannel(c)}>
            {c === '' ? 'All' : c === 'email' ? 'Email' : 'WhatsApp'}
          </Button>
        ))}
      </div>
      <div className="rounded-xl border bg-card">
        <Table>
          <THead>
            <TR>
              <TH>Name</TH>
              <TH>Channel</TH>
              <TH>Industry</TH>
              <TH>Status</TH>
              <TH>Updated</TH>
              <TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {list.data?.map((t) => (
              <TR key={t.id} data-testid="template-row">
                <TD>
                  <div className="font-medium">{t.name}</div>
                  <div className="max-w-md truncate text-xs text-muted-foreground">{t.subject ?? t.waTemplateName}</div>
                </TD>
                <TD>
                  <ChannelBadge channel={t.channel} />
                </TD>
                <TD>{t.industry?.name ?? 'Any'}</TD>
                <TD className="space-x-1">
                  {!t.active ? <Badge variant="secondary">inactive</Badge> : null}
                  {t.hasPlaceholders ? <Badge variant="warning">needs editing</Badge> : null}
                  {t.channel === 'whatsapp' ? (
                    t.waStatus ? (
                      <Badge variant={WA_STATUS_VARIANT[t.waStatus]} title={t.waRejectedReason ?? undefined}>
                        Meta: {t.waStatus}
                      </Badge>
                    ) : (
                      <Badge variant="secondary">not submitted</Badge>
                    )
                  ) : null}
                  {t.personalise ? <Badge variant="outline">AI line</Badge> : null}
                </TD>
                <TD className="text-xs text-muted-foreground">{new Date(t.updatedAt).toLocaleDateString()}</TD>
                <TD className="text-right whitespace-nowrap">
                  <Button size="sm" variant="ghost" onClick={() => setPreviewing(t)} aria-label={`Preview ${t.name}`}>
                    <Eye />
                  </Button>
                  {can('templates:manage') ? (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(t)} aria-label={`Edit ${t.name}`}>
                        <Pencil />
                      </Button>
                      {t.channel === 'whatsapp' && (!t.waStatus || t.waStatus === 'rejected') ? (
                        <Button size="sm" variant="ghost" onClick={() => run(() => api(`/templates/${t.id}/submit`, { method: 'POST' }), `${t.name} submitted to Meta.`)} aria-label={`Submit ${t.name}`}>
                          <Send />
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Delete ${t.name}`}
                        onClick={() => confirm(`Delete ${t.name}?`) && run(() => api(`/templates/${t.id}`, { method: 'DELETE' }), `${t.name} deleted.`)}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {list.data && !list.data.length ? <Empty>No templates yet.</Empty> : null}
      </div>
      {editing ? (
        <TemplateDialog
          template={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            setNotice({ kind: 'success', text: `${name} saved.` });
            list.reload();
          }}
        />
      ) : null}
      {previewing ? <PreviewDialog template={previewing} onClose={() => setPreviewing(null)} /> : null}
    </>
  );
}

function TemplateDialog({ template, onClose, onSaved }: { template: TemplateItem | null; onClose: () => void; onSaved: (name: string) => void }) {
  const industries = useApi<IndustryItem[]>('/industries');
  const [channel, setChannel] = React.useState<SendChannel>(template?.channel ?? 'email');
  const [form, setForm] = React.useState({
    name: template?.name ?? '',
    industryId: template?.industry?.id ?? '',
    subject: template?.subject ?? '',
    body: template?.body ?? '',
    personalise: template?.personalise ?? false,
    waTemplateName: template?.waTemplateName ?? '',
    waLanguage: template?.waLanguage ?? 'en',
    waCategory: template?.waCategory ?? 'marketing',
    active: template?.active ?? true,
  });
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const locked = channel === 'whatsapp' && !!template?.waStatus;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      name: form.name,
      industryId: form.industryId || null,
      body: form.body,
      active: form.active,
      ...(channel === 'email'
        ? { subject: form.subject, personalise: form.personalise }
        : { waTemplateName: locked ? undefined : form.waTemplateName, waLanguage: locked ? undefined : form.waLanguage, waCategory: form.waCategory }),
    };
    try {
      if (template) await api(`/templates/${template.id}`, { method: 'PATCH', json: body });
      else await api('/templates', { method: 'POST', json: { ...body, channel } });
      onSaved(form.name);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={template ? `Edit ${template.name}` : 'New template'} className="max-w-2xl">
      <form onSubmit={save} className="grid gap-4">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Channel" htmlFor="t-channel">
            <Select id="t-channel" value={channel} disabled={!!template} onChange={(e) => setChannel(e.target.value as SendChannel)}>
              <option value="email">Email</option>
              <option value="whatsapp">WhatsApp</option>
            </Select>
          </Field>
          <Field label="Industry" htmlFor="t-industry">
            <Select id="t-industry" value={form.industryId} onChange={(e) => set('industryId', e.target.value)}>
              <option value="">Any industry</option>
              {industries.data?.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Name" htmlFor="t-name">
          <Input id="t-name" required value={form.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        {channel === 'email' ? (
          <Field label="Subject" htmlFor="t-subject">
            <Input id="t-subject" required value={form.subject} onChange={(e) => set('subject', e.target.value)} />
          </Field>
        ) : (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Meta template name" htmlFor="t-waname" hint={locked ? 'Fixed once submitted' : 'lower_case_with_underscores'}>
              <Input id="t-waname" required disabled={locked} value={form.waTemplateName} onChange={(e) => set('waTemplateName', e.target.value)} />
            </Field>
            <Field label="Language" htmlFor="t-walang">
              <Input id="t-walang" required disabled={locked} value={form.waLanguage} onChange={(e) => set('waLanguage', e.target.value)} />
            </Field>
            <Field label="Category" htmlFor="t-wacat">
              <Select id="t-wacat" value={form.waCategory} onChange={(e) => set('waCategory', e.target.value)}>
                <option value="marketing">Marketing</option>
                <option value="utility">Utility</option>
              </Select>
            </Field>
          </div>
        )}
        <Field
          label="Body"
          htmlFor="t-body"
          hint={`Variables: ${TEMPLATE_VARIABLES.filter((v) => channel === 'email' || v !== 'one_line_personalisation')
            .map((v) => `{{${v}}}`)
            .join(' ')}. The footer with your address and the unsubscribe link is added to every email automatically.`}
        >
          <Textarea id="t-body" required rows={10} value={form.body} onChange={(e) => set('body', e.target.value)} />
        </Field>
        {locked ? <Alert>Changing the text of a submitted template sends it back for Meta’s review.</Alert> : null}
        <div className="flex flex-wrap gap-4 text-sm">
          {channel === 'email' ? (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.personalise} onChange={(e) => set('personalise', e.target.checked)} />
              Add an AI-written opening line (one sentence, from the lead’s own details only)
            </label>
          ) : null}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} />
            Active
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PreviewDialog({ template, onClose }: { template: TemplateItem; onClose: () => void }) {
  const [preview, setPreview] = React.useState<TemplatePreview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    api<TemplatePreview>(`/templates/${template.id}/preview`, { method: 'POST', json: {} })
      .then(setPreview)
      .catch((err) => setError(errorMessage(err)));
  }, [template.id]);
  return (
    <Dialog open onClose={onClose} title={`Preview: ${template.name}`} description={preview?.sample ? `With ${preview.sample.companyName}` : 'With sample values'} className="max-w-2xl">
      {error ? <Alert variant="error">{error}</Alert> : null}
      {preview ? (
        <div className="grid gap-3 text-sm">
          {preview.subject ? (
            <div>
              <span className="text-muted-foreground">Subject: </span>
              <span className="font-medium">{preview.subject}</span>
            </div>
          ) : null}
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-md border bg-muted/30 p-3 font-sans" data-testid="template-preview">
            {preview.text}
          </pre>
        </div>
      ) : null}
    </Dialog>
  );
}
