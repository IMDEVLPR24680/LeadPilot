import type { CategoryMethod, CompanyStatusValue } from '@leadpilot/shared';
import { Badge } from '@/components/ui/badge';

const STATUS_LABELS: Record<CompanyStatusValue, string> = {
  new: 'New',
  review: 'Needs review',
  active: 'Active',
  contacted: 'Contacted',
  qualified: 'Qualified',
  customer: 'Customer',
  do_not_contact: 'Do not contact',
};

export function statusLabel(s: CompanyStatusValue): string {
  return STATUS_LABELS[s] ?? s;
}

export function StatusBadge({ status }: { status: CompanyStatusValue }) {
  const variant = status === 'review' ? 'warning' : status === 'do_not_contact' ? 'destructive' : status === 'new' ? 'default' : 'secondary';
  return <Badge variant={variant}>{statusLabel(status)}</Badge>;
}

const METHOD_LABELS: Record<CategoryMethod, string> = { rule: 'keywords', llm: 'AI', manual: 'set by admin', import: 'imported' };

/** Categorisation confidence: below 0.5 goes to review, 0.5–0.7 used the AI fallback. */
export function ConfidenceBadge({ value, method }: { value: number | null; method: CategoryMethod | null }) {
  if (value === null) return null;
  const variant = value < 0.5 ? 'destructive' : value < 0.7 ? 'warning' : 'outline';
  return (
    <Badge variant={variant} title={method ? `Categorised by ${METHOD_LABELS[method]}` : undefined}>
      {Math.round(value * 100)}%{method === 'llm' ? ' · AI' : ''}
    </Badge>
  );
}
