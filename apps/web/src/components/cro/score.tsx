'use client';

import { WEIGHT_KEYS, type QualificationItem } from '@leadpilot/shared';
import { Badge } from '@/components/ui/badge';
import { when } from '@/components/messaging/common';

export const SIGNAL_LABELS: Record<string, string> = {
  interest: 'Interest',
  industry_fit: 'Industry fit',
  intent: 'Need',
  timeline: 'Timeline',
  budget: 'Budget',
  decision_maker: 'Decision-maker',
};

export function ScoreBadge({ score, threshold = 70 }: { score: number | null; threshold?: number }) {
  if (score === null) return null;
  return (
    <Badge variant={score >= threshold ? 'success' : score >= 40 ? 'warning' : 'secondary'} title="Qualification score">
      {score}
    </Badge>
  );
}

/** The playbook score, signal by signal: what the agent judged and what each is worth. */
export function ScoreBreakdown({ q }: { q: QualificationItem }) {
  return (
    <div className="grid gap-3 text-sm" data-testid="score-breakdown">
      <div className="flex items-baseline justify-between">
        <span className="text-3xl font-semibold" data-testid="score">
          {q.score}
        </span>
        <span className="text-xs text-muted-foreground">of 100{q.modelScore !== null ? ` · AI's own guess ${q.modelScore}` : ''}</span>
      </div>
      <ul className="grid gap-1.5">
        {WEIGHT_KEYS.map((k) => {
          const b = q.breakdown[k];
          return (
            <li key={k} className="grid gap-0.5">
              <div className="flex justify-between text-xs">
                <span>
                  {SIGNAL_LABELS[k]}: <span className="font-medium">{b.signal}</span>
                </span>
                <span className="text-muted-foreground">
                  {b.points}/{b.max}
                </span>
              </div>
              <div className="h-1.5 rounded bg-muted">
                <div className="h-1.5 rounded bg-primary" style={{ width: `${b.max ? (b.points / b.max) * 100 : 0}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
      <div className="grid gap-1 text-xs">
        <div>
          <span className="text-muted-foreground">Intent:</span> {q.intent || '—'}
          {q.explicitInterest ? (
            <Badge variant="success" className="ml-1">
              asked for a call / details
            </Badge>
          ) : null}
        </div>
        <div className="text-muted-foreground">{q.rationale}</div>
        <div className="text-muted-foreground">
          {q.model ?? ''} {q.costUsd !== null ? `· $${q.costUsd.toFixed(4)}` : ''} · {when(q.qualifiedAt)}
        </div>
      </div>
    </div>
  );
}
