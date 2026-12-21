'use client';

import * as React from 'react';
import { Download, Upload } from 'lucide-react';
import {
  API_PREFIX,
  COMPANY_STATUSES,
  EDITABLE_COMPANY_STATUSES,
  type IndustryItem,
  type LeadListItem,
  type Paginated,
  type SourceItem,
} from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { Can, useSession } from '@/lib/session';
import { Empty } from '@/components/page';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { LeadDialog } from './lead-dialog';
import { ImportDialog } from './import-dialog';
import { ConfidenceBadge, StatusBadge, statusLabel } from './badges';

type Notice = { kind: 'success' | 'error'; text: string } | null;

export function LeadsTable({ mode }: { mode: 'all' | 'review' }) {
  const { can } = useSession();
  const [search, setSearch] = React.useState('');
  const [industryId, setIndustryId] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [sourceId, setSourceId] = React.useState('');
  const [country, setCountry] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [notice, setNotice] = React.useState<Notice>(null);

  const filters = new URLSearchParams({
    ...(search ? { search } : {}),
    ...(industryId ? { industryId } : {}),
    ...(status && mode === 'all' ? { status } : {}),
    ...(sourceId ? { sourceId } : {}),
    ...(country ? { country } : {}),
  });
  const listPath = `${mode === 'review' ? '/leads/review' : '/leads'}?${new URLSearchParams({ ...Object.fromEntries(filters), page: String(page), pageSize: '25' })}`;
  const leads = useApi<Paginated<LeadListItem>>(listPath);
  const industries = useApi<IndustryItem[]>('/industries');
  const sources = useApi<SourceItem[]>(can('sources:read') ? '/sources' : null);
  const totalPages = leads.data ? Math.max(1, Math.ceil(leads.data.total / leads.data.pageSize)) : 1;

  React.useEffect(() => setSelected(new Set()), [listPath]);

  const ids = leads.data?.items.map((l) => l.id) ?? [];
  const allChecked = ids.length > 0 && ids.every((id) => selected.has(id));

  async function bulk(body: Record<string, unknown>, done: string) {
    try {
      const res = await api<{ count: number }>('/leads/bulk', { method: 'POST', json: { ...body, ids: [...selected] } });
      setNotice({ kind: 'success', text: `${res.count} lead${res.count === 1 ? '' : 's'} ${done}.` });
      setSelected(new Set());
      leads.reload();
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    }
  }

  function resetPage<T>(set: (v: T) => void) {
    return (v: T) => {
      set(v);
      setPage(1);
    };
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input
          placeholder="Search name, domain, city, exact email or phone"
          aria-label="Search leads"
          className="w-80"
          value={search}
          onChange={(e) => resetPage(setSearch)(e.target.value)}
        />
        <Select aria-label="Filter by industry" className="w-40" value={industryId} onChange={(e) => resetPage(setIndustryId)(e.target.value)}>
          <option value="">All industries</option>
          <option value="none">No industry</option>
          {industries.data?.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </Select>
        {mode === 'all' ? (
          <Select aria-label="Filter by status" className="w-40" value={status} onChange={(e) => resetPage(setStatus)(e.target.value)}>
            <option value="">All statuses</option>
            {COMPANY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </Select>
        ) : null}
        {sources.data ? (
          <Select aria-label="Filter by source" className="w-48" value={sourceId} onChange={(e) => resetPage(setSourceId)(e.target.value)}>
            <option value="">All sources</option>
            {sources.data.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        ) : null}
        <Input
          aria-label="Filter by country code"
          placeholder="Country (PK)"
          className="w-28 uppercase"
          maxLength={2}
          value={country}
          onChange={(e) => {
            const v = e.target.value.toUpperCase();
            if (v.length === 0 || v.length === 2) resetPage(setCountry)(v);
          }}
        />
        <div className="ml-auto flex gap-2">
          <Can permission="leads:import">
            <Button variant="outline" onClick={() => setImporting(true)}>
              <Upload /> Import CSV
            </Button>
          </Can>
          <Can permission="leads:export">
            <a
              className="inline-flex h-9 items-center gap-2 rounded-md border bg-card px-4 text-sm font-medium shadow-xs hover:bg-accent"
              href={`${API_PREFIX}/leads/export?${new URLSearchParams({ ...Object.fromEntries(filters), ...(mode === 'review' ? { status: 'review' } : {}) })}`}
            >
              <Download className="size-4" /> Export CSV
            </a>
          </Can>
        </div>
      </div>

      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      {leads.error ? <Alert variant="error">{leads.error}</Alert> : null}

      {selected.size ? (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border bg-primary/5 px-3 py-2 text-sm" role="toolbar" aria-label="Bulk actions">
          <span className="font-medium">{selected.size} selected</span>
          <Can permission="leads:update">
            <Select
              aria-label="Set industry for selected"
              className="h-8 w-44"
              value=""
              onChange={(e) => e.target.value && bulk({ action: 'set_industry', industryId: e.target.value === 'none' ? null : e.target.value }, 'updated')}
            >
              <option value="">Set industry…</option>
              {industries.data?.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
              <option value="none">Clear (send to review)</option>
            </Select>
            <Select
              aria-label="Set status for selected"
              className="h-8 w-40"
              value=""
              onChange={(e) => e.target.value && bulk({ action: 'set_status', status: e.target.value }, 'updated')}
            >
              <option value="">Set status…</option>
              {EDITABLE_COMPANY_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(s)}
                </option>
              ))}
            </Select>
          </Can>
          <Can permission="leads:delete">
            <Button
              size="sm"
              variant="destructive"
              onClick={() => confirm(`Delete ${selected.size} leads and their contacts? This can't be undone.`) && bulk({ action: 'delete' }, 'deleted')}
            >
              Delete
            </Button>
          </Can>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      ) : null}

      <div className="rounded-xl border bg-card">
        <Table>
          <THead>
            <TR>
              <TH className="w-10">
                <input
                  type="checkbox"
                  aria-label="Select all on this page"
                  className="size-4 accent-[var(--primary)]"
                  checked={allChecked}
                  onChange={(e) => setSelected(e.target.checked ? new Set(ids) : new Set())}
                />
              </TH>
              <TH>Company</TH>
              <TH>Contact</TH>
              <TH>Location</TH>
              <TH>Industry</TH>
              <TH>Status</TH>
              <TH>Source</TH>
              <TH>Collected</TH>
            </TR>
          </THead>
          <TBody>
            {leads.data?.items.map((l) => (
              <TR key={l.id} className="cursor-pointer hover:bg-muted/40" onClick={() => setOpenId(l.id)} data-testid="lead-row">
                <TD onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={`Select ${l.name}`}
                    className="size-4 accent-[var(--primary)]"
                    checked={selected.has(l.id)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(l.id);
                      else next.delete(l.id);
                      setSelected(next);
                    }}
                  />
                </TD>
                <TD>
                  <button className="text-left font-medium hover:underline" onClick={() => setOpenId(l.id)}>
                    {l.name}
                  </button>
                  <div className="text-xs text-muted-foreground">{l.domain ?? 'No website'}</div>
                </TD>
                <TD className="text-sm">
                  <div>{l.email ?? <span className="text-muted-foreground">No email</span>}</div>
                  <div className="text-xs text-muted-foreground">{l.phone ?? ''}</div>
                </TD>
                <TD className="text-sm">{[l.city, l.country].filter(Boolean).join(', ') || '—'}</TD>
                <TD>
                  <div className="flex items-center gap-1.5">
                    {l.industry ? <Badge variant="secondary">{l.industry.name}</Badge> : <span className="text-sm text-muted-foreground">None</span>}
                    <ConfidenceBadge value={l.industryConfidence} method={l.categoryMethod} />
                  </div>
                </TD>
                <TD>
                  <StatusBadge status={l.status} />
                </TD>
                <TD className="text-sm text-muted-foreground">{l.source?.name ?? '—'}</TD>
                <TD className="text-sm text-muted-foreground">{new Date(l.collectedAt).toLocaleDateString()}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {leads.data?.items.length === 0 ? (
          <Empty>{mode === 'review' ? 'The review queue is empty.' : 'No leads match these filters.'}</Empty>
        ) : null}
        {leads.data ? (
          <div className="flex items-center justify-between border-t px-4 py-2 text-sm text-muted-foreground">
            <span>
              {leads.data.totalCapped ? `${leads.data.total.toLocaleString()}+ leads` : `${leads.data.total.toLocaleString()} lead${leads.data.total === 1 ? '' : 's'}`} · page {page} of {totalPages}
              {leads.data.totalCapped ? ' · filter to see past the first 10,000' : null}
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <LeadDialog
        id={openId}
        industries={industries.data ?? []}
        onClose={() => setOpenId(null)}
        onChanged={(text) => {
          setNotice({ kind: 'success', text });
          leads.reload();
        }}
      />
      <ImportDialog
        open={importing}
        onClose={() => setImporting(false)}
        onDone={(text) => {
          setImporting(false);
          setNotice({ kind: 'success', text });
          leads.reload();
        }}
      />
    </>
  );
}
