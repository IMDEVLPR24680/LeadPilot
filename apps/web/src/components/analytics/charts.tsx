'use client';

import * as React from 'react';
import type { Rate } from '@leadpilot/shared';
import { cn } from '@/lib/utils';

/** Small, dependency-free charts. One measure per chart, one hue (the primary token), thin marks. */

export function percent(r: Rate | number | null | undefined, digits = 1): string {
  const v = typeof r === 'number' || r === null || r === undefined ? r : r.rate;
  return v === null || v === undefined ? '—' : `${(v * 100).toFixed(digits)}%`;
}

export function Kpi({ label, value, hint, testId }: { label: string; value: React.ReactNode; hint?: React.ReactNode; testId?: string }) {
  return (
    <div className="rounded-lg border bg-card p-4" data-testid={testId}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint ? <div className="mt-1 text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

/** A labelled rate with its count, e.g. "Opened 31.2% (156 of 500)". */
export function RateRow({ label, rate, warnAbove }: { label: string; rate: Rate; warnAbove?: number }) {
  const high = warnAbove !== undefined && rate.rate !== null && rate.rate > warnAbove;
  return (
    <div className="flex items-baseline justify-between gap-3 border-b py-1.5 text-sm last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn('tabular-nums', high && 'font-medium text-destructive')}>
        {percent(rate)} <span className="text-xs text-muted-foreground">({rate.count.toLocaleString()} of {rate.of.toLocaleString()})</span>
        {high ? <span className="ml-1 text-xs">above limit</span> : null}
      </span>
    </div>
  );
}

/** Daily bars for one metric. Hover a bar for its day and value. */
export function DailyBars({ title, days, values }: { title: string; days: string[]; values: number[] }) {
  const [hover, setHover] = React.useState<number | null>(null);
  const w = 320;
  const h = 96;
  const max = Math.max(1, ...values);
  const slot = w / Math.max(1, values.length);
  const gap = values.length > 60 ? 0.5 : 2;
  const bw = Math.max(1, slot - gap);
  const total = values.reduce((a, b) => a + b, 0);
  const shown = hover === null ? null : { day: days[hover]!, v: values[hover]! };
  return (
    <figure className="rounded-lg border bg-card p-3" data-testid="daily-chart">
      <figcaption className="flex items-baseline justify-between text-sm">
        <span className="font-medium">{title}</span>
        <span className="tabular-nums text-xs text-muted-foreground">{shown ? `${shown.day}: ${shown.v.toLocaleString()}` : `${total.toLocaleString()} total`}</span>
      </figcaption>
      <svg viewBox={`0 0 ${w} ${h + 1}`} className="mt-2 h-24 w-full text-primary" preserveAspectRatio="none" role="img" aria-label={`${title}, ${total} in total`} onMouseLeave={() => setHover(null)}>
        <line x1={0} x2={w} y1={h + 0.5} y2={h + 0.5} className="stroke-border" strokeWidth={1} />
        {values.map((v, i) => {
          const bh = v ? Math.max(2, (v / max) * (h - 4)) : 0;
          const x = i * slot + gap / 2;
          const r = Math.min(4, bw / 2, bh);
          return (
            <g key={days[i]} onMouseEnter={() => setHover(i)}>
              <rect x={i * slot} y={0} width={slot} height={h} fill="transparent" />
              {bh ? (
                <path
                  d={`M${x},${h} V${h - bh + r} Q${x},${h - bh} ${x + r},${h - bh} H${x + bw - r} Q${x + bw},${h - bh} ${x + bw},${h - bh + r} V${h} Z`}
                  fill="currentColor"
                  opacity={hover === null || hover === i ? 0.85 : 0.35}
                />
              ) : null}
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
        <span>{days[0]}</span>
        <span>{days.at(-1)}</span>
      </div>
    </figure>
  );
}

/** Horizontal bars, longest first is the caller's job. Each step shows its share of the first. */
export function Funnel({ steps }: { steps: { step: string; count: number }[] }) {
  const max = Math.max(1, ...steps.map((s) => s.count));
  const first = steps[0]?.count ?? 0;
  return (
    <div className="grid gap-2" data-testid="funnel">
      {steps.map((s) => (
        <div key={s.step} className="grid grid-cols-[7rem_1fr_6rem] items-center gap-3 text-sm" title={`${s.step}: ${s.count.toLocaleString()}`}>
          <span className="text-muted-foreground">{s.step}</span>
          <div className="h-5 rounded-r bg-muted/40">
            <div className="h-5 rounded-r bg-primary/85" style={{ width: `${(s.count / max) * 100}%`, minWidth: s.count ? 2 : 0 }} />
          </div>
          <span className="text-right tabular-nums">
            {s.count.toLocaleString()}
            {first && s !== steps[0] ? <span className="ml-1 text-xs text-muted-foreground">{percent(s.count / first, 0)}</span> : null}
          </span>
        </div>
      ))}
    </div>
  );
}
