'use client';

import { PageHeader, RequirePage } from '@/components/page';
import { LeadsTable } from '@/components/leads/leads-table';

export default function ReviewQueuePage() {
  return (
    <RequirePage permission="leads:read">
      <PageHeader
        title="Review queue"
        description="Leads the categoriser wasn't sure about (confidence under 50%) or couldn't place. Pick an industry to move a lead out of review."
      />
      <LeadsTable mode="review" />
    </RequirePage>
  );
}
