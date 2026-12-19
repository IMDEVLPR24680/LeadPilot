import type { Qualification } from '@prisma/client';
import { scoreBreakdown, type PlaybookWeights, type QualificationItem, type WeightKey } from '@leadpilot/shared';

export function signalsFromRow(q: Qualification): Record<WeightKey, string> {
  return {
    interest: q.interestLevel,
    industry_fit: q.industryFit,
    intent: q.need ?? 'none',
    timeline: q.timelineSignal,
    budget: q.budgetSignal,
    decision_maker: q.decisionMaker,
  };
}

export function toQualificationItem(q: Qualification, weights: PlaybookWeights): QualificationItem {
  return {
    id: q.id,
    score: q.score,
    modelScore: q.modelScore,
    breakdown: scoreBreakdown(signalsFromRow(q), weights),
    intent: q.intent,
    explicitInterest: q.explicitInterest,
    rationale: q.rationale,
    action: q.action,
    model: q.model,
    costUsd: q.costUsd === null ? null : Number(q.costUsd),
    qualifiedAt: q.qualifiedAt.toISOString(),
  };
}
