import type { CrmStageValue } from '@leadpilot/shared';
import { Badge } from '@/components/ui/badge';

export const STAGE_LABEL: Record<CrmStageValue, string> = {
  new: 'New',
  contacted: 'Contacted',
  meeting: 'Meeting',
  proposal: 'Proposal',
  won: 'Won',
  lost: 'Lost',
};

export function StageBadge({ stage }: { stage: CrmStageValue }) {
  return <Badge variant={stage === 'won' ? 'success' : stage === 'lost' ? 'secondary' : stage === 'new' ? 'default' : 'outline'}>{STAGE_LABEL[stage]}</Badge>;
}
