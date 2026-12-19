'use client';

import * as React from 'react';
import Link from 'next/link';
import { CRM_STAGES, type CrmLeadItem, type IndustryItem, type Paginated } from '@leadpilot/shared';
import { STAGE_LABEL, StageBadge } from '@/components/cro/stage';
import { useApi } from '@/lib/use-api';
import { useSession } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { ChannelBadge, Pager, when } from '@/components/messaging/common';
import { ScoreBadge } from '@/components/cro/score';
import { Alert } from '@/components/ui/alert';
import { Input, Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

export default function QualifiedLeadsPage() {
  return (
    <RequirePage permission="crm:read">
      <QualifiedLeads />
    </RequirePage>
  );
}

function QualifiedLeads() {
  const { can } = useSession();
  const [stage, setStage] = React.useState('');
  const [industryId, setIndustryId] = React.useState('');
  const [assigned, setAssigned] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [page, setPage] = React.useState(1);
  const industries = useApi<IndustryItem[]>('/industries');
  const q = new URLSearchParams({
    page: String(page),
    pageSize: '25',
    ...(stage ? { stage } : {}),
    ...(industryId ? { industryId } : {}),
    ...(assigned ? { assignedToId: assigned } : {}),
    ...(search ? { search } : {}),
  });
  const list = useApi<Paginated<CrmLeadItem>>(`/crm/leads?${q}`);
  const reset = () => setPage(1);

  return (
    <>
      <PageHeader
        title="Qualified leads"
        description={
          can('crm:assign')
            ? 'Leads the CRO agent qualified and handed over. Each new one is assigned in turn to the staff of its industry group.'
            : 'Qualified leads assigned to you.'
        }
      />
      <div className="mb-3 grid gap-2 sm:grid-cols-4">
        <Input placeholder="Search company…" aria-label="Search" value={search} onChange={(e) => (setSearch(e.target.value), reset())} />
        <Select aria-label="Stage" value={stage} onChange={(e) => (setStage(e.target.value), reset())}>
          <option value="">All stages</option>
          {CRM_STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABEL[s]}
            </option>
          ))}
        </Select>
        <Select aria-label="Industry" value={industryId} onChange={(e) => (setIndustryId(e.target.value), reset())}>
          <option value="">All industries</option>
          {industries.data?.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Assigned" value={assigned} onChange={(e) => (setAssigned(e.target.value), reset())}>
          <option value="">Anyone</option>
          <option value="me">Assigned to me</option>
          {can('crm:assign') ? <option value="none">Unassigned</option> : null}
        </Select>
      </div>
      {list.error ? <Alert variant="error">{list.error}</Alert> : null}
      <div className="rounded-xl border bg-card">
        <Table>
          <THead>
            <TR>
              <TH>Company</TH>
              <TH>Score</TH>
              <TH>Stage</TH>
              <TH>Assigned to</TH>
              <TH>Channel</TH>
              <TH>Handed over</TH>
            </TR>
          </THead>
          <TBody>
            {list.data?.items.map((l) => (
              <TR key={l.id} data-testid="crm-row">
                <TD>
                  <Link href={`/qualified-leads/${l.id}`} className="font-medium hover:underline">
                    {l.company.name}
                  </Link>
                  <div className="text-xs text-muted-foreground">
                    {[l.contact.name, l.company.industry, l.company.city].filter(Boolean).join(' · ')}
                  </div>
                </TD>
                <TD>
                  <ScoreBadge score={l.score} />
                </TD>
                <TD>
                  <StageBadge stage={l.stage} />
                </TD>
                <TD>{l.assignedTo?.name ?? <span className="text-muted-foreground">Unassigned</span>}</TD>
                <TD>{l.channel ? <ChannelBadge channel={l.channel} /> : null}</TD>
                <TD className="text-xs text-muted-foreground">{when(l.createdAt)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {list.data && !list.data.items.length ? <Empty>No qualified leads yet. They appear here when the CRO agent hands a prospect over.</Empty> : null}
        {list.data ? (
          <div className="border-t px-3 pb-2">
            <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />
          </div>
        ) : null}
      </div>
    </>
  );
}
