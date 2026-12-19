'use client';

import { PageHeader, RequirePage } from '@/components/page';
import { LeadsTable } from '@/components/leads/leads-table';

export default function LeadsPage() {
  return (
    <RequirePage permission="leads:read">
      <PageHeader
        title="Leads"
        description="Companies collected from their own websites, licensed sources and imports, de-duplicated and sorted by industry. Click a lead to edit it."
      />
      <LeadsTable mode="all" />
    </RequirePage>
  );
}
