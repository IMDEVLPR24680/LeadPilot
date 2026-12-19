import { CronExpressionParser } from 'cron-parser';
import {
  actionSchema,
  conditionGroupSchema,
  triggerSchema,
  type AutomationAction,
  type AutomationTrigger,
  type ConditionGroup,
  type SendWindow,
} from '@leadpilot/shared';
import { z } from 'zod';
import { inSendWindow } from '../messaging/dispatcher.service';

/** Pure helpers for the rule engine (unit-tested in rules.spec.ts). */

export interface ParsedRule {
  trigger: AutomationTrigger;
  conditions: ConditionGroup;
  actions: AutomationAction[];
}

/** Rules are validated when saved; a row that no longer parses is treated as broken, not guessed at. */
export function parseRule(row: { triggerType: string; triggerConfig: unknown; conditionsJson: unknown; actionsJson: unknown }): ParsedRule | null {
  const trigger = triggerSchema.safeParse({ type: row.triggerType, ...(row.triggerConfig as object) });
  const conditions = conditionGroupSchema.safeParse(row.conditionsJson ?? {});
  const actions = z.array(actionSchema).safeParse(row.actionsJson);
  if (!trigger.success || !conditions.success || !actions.success) return null;
  return { trigger: trigger.data, conditions: conditions.data, actions: actions.data };
}

/** Loop guard: an event caused by automation can trigger rules, but only this many steps deep. */
export const MAX_DEPTH = 3;
/** Brief §6.4: stop after 3 unanswered follow-ups. */
export const MAX_UNANSWERED_FOLLOWUPS = 3;
/** Decision 1.2: at most one automated message per contact per 24 hours, across rules. */
export const AUTOMATED_PER_CONTACT_HOURS = 24;
/** "No reply" only looks this far past the X days, so switching a rule on doesn't message old leads. */
export const NO_RESPONSE_LOOKBACK_DAYS = 7;

/** Where no campaign sets the hours: business hours in the contact's country. */
const COUNTRY_TZ: Record<string, string> = {
  PK: 'Asia/Karachi',
  IN: 'Asia/Kolkata',
  BD: 'Asia/Dhaka',
  AE: 'Asia/Dubai',
  SA: 'Asia/Riyadh',
  QA: 'Asia/Qatar',
  OM: 'Asia/Muscat',
  KW: 'Asia/Kuwait',
  BH: 'Asia/Bahrain',
  TR: 'Europe/Istanbul',
  GB: 'Europe/London',
  IE: 'Europe/Dublin',
  DE: 'Europe/Berlin',
  FR: 'Europe/Paris',
  NL: 'Europe/Amsterdam',
  IT: 'Europe/Rome',
  ES: 'Europe/Madrid',
  US: 'America/New_York',
  CA: 'America/Toronto',
  AU: 'Australia/Sydney',
  CN: 'Asia/Shanghai',
  SG: 'Asia/Singapore',
  MY: 'Asia/Kuala_Lumpur',
  ZA: 'Africa/Johannesburg',
  EG: 'Africa/Cairo',
  NG: 'Africa/Lagos',
  KE: 'Africa/Nairobi',
};
/** Friday–Saturday weekend countries. */
const FRI_SAT_WEEKEND = new Set(['SA', 'QA', 'OM', 'KW', 'BH', 'EG']);

export function defaultSendHours(country: string | null | undefined, businessTz: string): { window: SendWindow; timezone: string } {
  const c = country?.toUpperCase() ?? '';
  // ISO weekdays, Monday = 1 … Sunday = 7 (as in campaign send windows).
  const days = FRI_SAT_WEEKEND.has(c) ? [7, 1, 2, 3, 4] : [1, 2, 3, 4, 5];
  return { window: { days, startHour: 9, endHour: 18 }, timezone: COUNTRY_TZ[c] ?? businessTz };
}

/** Milliseconds until the window next opens (0 if it is open now). Checks hour by hour, up to 8 days. */
export function msUntilWindow(window: SendWindow | null | undefined, timezone: string, now = new Date()): number {
  if (inSendWindow(window, timezone, now)) return 0;
  const hour = 3600_000;
  const start = Math.ceil(now.getTime() / hour) * hour;
  for (let t = start; t < now.getTime() + 8 * 24 * hour; t += hour) {
    if (inSendWindow(window, timezone, new Date(t))) return t - now.getTime();
  }
  return 24 * hour;
}

export function validCron(expr: string, tz: string): boolean {
  try {
    CronExpressionParser.parse(expr, { tz });
    return expr.trim().split(/\s+/).length === 5;
  } catch {
    return false;
  }
}

/** The latest time the cron fired at or before `now`, in the business time zone. */
export function lastTick(expr: string, tz: string, now: Date): Date {
  return CronExpressionParser.parse(expr, { currentDate: new Date(now.getTime() + 1000), tz }).prev().toDate();
}

/** "No reply" key: one fire per conversation per message we sent. */
export function noResponseKey(conversationId: string, lastOutboundAt: Date): string {
  return `${conversationId}:${lastOutboundAt.toISOString()}`;
}
