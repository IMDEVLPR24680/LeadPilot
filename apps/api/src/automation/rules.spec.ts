import { checkCondition, checkConditions, describeRule, type AutomationFacts } from '@leadpilot/shared';
import { daysBetween, localToday, rate, zonedMidnight } from '../analytics/analytics.service';
import { prefilter } from './engine.service';
import { defaultSendHours, lastTick, msUntilWindow, noResponseKey, parseRule, validCron } from './rules';

const facts: AutomationFacts = {
  industry: 'ind-1',
  country: 'PK',
  city: 'Karachi',
  lead_status: 'contacted',
  tags: ['hot', 'engaged'],
  source: null,
  channel: 'email',
  campaign: 'camp-1',
  conversation_status: 'open',
  score: 72,
  crm_stage: null,
  wa_opt_in: 'opted_in',
  has_email: true,
  has_phone: false,
  unanswered_followups: 1,
  days_since_created: 10,
};

describe('conditions', () => {
  it('compares text case-insensitively', () => {
    expect(checkCondition({ field: 'city', op: 'is', value: 'karachi' }, facts)).toBe(true);
    expect(checkCondition({ field: 'country', op: 'is_not', value: 'pk' }, facts)).toBe(false);
    expect(checkCondition({ field: 'city', op: 'contains', value: 'arach' }, facts)).toBe(true);
  });

  it('handles lists, numbers, booleans and unset values', () => {
    expect(checkCondition({ field: 'tags', op: 'is', value: 'HOT' }, facts)).toBe(true);
    expect(checkCondition({ field: 'tags', op: 'not_in', value: ['cold'] }, facts)).toBe(true);
    expect(checkCondition({ field: 'lead_status', op: 'in', value: ['new', 'contacted'] }, facts)).toBe(true);
    expect(checkCondition({ field: 'score', op: 'gte', value: 70 }, facts)).toBe(true);
    expect(checkCondition({ field: 'score', op: 'lte', value: 70 }, facts)).toBe(false);
    expect(checkCondition({ field: 'has_phone', op: 'is', value: false }, facts)).toBe(true);
    expect(checkCondition({ field: 'crm_stage', op: 'is_not_set' }, facts)).toBe(true);
    expect(checkCondition({ field: 'source', op: 'is', value: '' }, facts)).toBe(false);
    // A missing number never passes a numeric test.
    expect(checkCondition({ field: 'score', op: 'gte', value: 0 }, { ...facts, score: null })).toBe(false);
  });

  it('combines with all / any; no conditions means every lead', () => {
    const a = { field: 'city' as const, op: 'is' as const, value: 'Lahore' };
    const b = { field: 'score' as const, op: 'gte' as const, value: 50 };
    expect(checkConditions({ match: 'all', conditions: [a, b] }, facts)).toBe(false);
    expect(checkConditions({ match: 'any', conditions: [a, b] }, facts)).toBe(true);
    expect(checkConditions({ match: 'all', conditions: [] }, facts)).toBe(true);
  });
});

describe('rules', () => {
  const row = {
    triggerType: 'event',
    triggerConfig: { event: 'lead.no_response', days: 3, channel: 'email' },
    conditionsJson: { match: 'all', conditions: [] },
    actionsJson: [{ type: 'send_template', channel: 'whatsapp', templateId: '3b241101-e2bb-4255-8caf-4136c566a962' }],
  };

  it('parses a stored rule and refuses a broken one', () => {
    expect(parseRule(row)?.trigger).toEqual({ type: 'event', event: 'lead.no_response', days: 3, channel: 'email' });
    expect(parseRule({ ...row, actionsJson: [{ type: 'launch_rockets' }] })).toBeNull();
    expect(parseRule({ ...row, triggerConfig: { event: 'lead.exploded' } })).toBeNull();
  });

  it('describes the brief’s example rule in plain words', () => {
    expect(describeRule(parseRule(row)!)).toBe('When a lead hasn\'t replied for 3 days on email: send a WhatsApp template.');
  });

  it('keys "no reply" runs by conversation and our last message', () => {
    const t = new Date('2026-12-01T10:00:00Z');
    expect(noResponseKey('c1', t)).toBe('c1:2026-12-01T10:00:00.000Z');
    expect(noResponseKey('c1', t)).not.toBe(noResponseKey('c1', new Date(t.getTime() + 1)));
  });
});

describe('send hours', () => {
  it('uses the country’s weekend and time zone', () => {
    expect(defaultSendHours('PK', 'UTC')).toEqual({ window: { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18 }, timezone: 'Asia/Karachi' });
    expect(defaultSendHours('sa', 'UTC').window.days).toEqual([7, 1, 2, 3, 4]);
    expect(defaultSendHours(null, 'Asia/Dubai').timezone).toBe('Asia/Dubai');
  });

  it('waits until the window opens', () => {
    const window = { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 18 };
    // Monday 2026-12-07 10:00 in Karachi (05:00 UTC): open.
    expect(msUntilWindow(window, 'Asia/Karachi', new Date('2026-12-07T05:00:00Z'))).toBe(0);
    // Saturday 2026-12-05 12:00 Karachi: waits until Monday 09:00 Karachi (04:00 UTC).
    const sat = new Date('2026-12-05T07:00:00Z');
    expect(sat.getTime() + msUntilWindow(window, 'Asia/Karachi', sat)).toBe(Date.parse('2026-12-07T04:00:00Z'));
    expect(msUntilWindow(null, 'UTC')).toBe(0);
  });
});

describe('cron', () => {
  it('validates 5-field expressions', () => {
    expect(validCron('0 10 * * 1-5', 'Asia/Karachi')).toBe(true);
    expect(validCron('0 0 10 * * 1-5', 'Asia/Karachi')).toBe(false);
    expect(validCron('every day', 'UTC')).toBe(false);
  });

  it('finds the last tick in the business time zone', () => {
    // 10:00 Karachi = 05:00 UTC.
    expect(lastTick('0 10 * * *', 'Asia/Karachi', new Date('2026-12-07T06:30:00Z')).toISOString()).toBe('2026-12-07T05:00:00.000Z');
    expect(lastTick('0 10 * * *', 'Asia/Karachi', new Date('2026-12-07T04:59:00Z')).toISOString()).toBe('2026-12-06T05:00:00.000Z');
  });

  it('narrows time-rule leads in the database only for "all" rules', () => {
    expect(prefilter({ match: 'any', conditions: [{ field: 'industry', op: 'is', value: 'x' }] })).toEqual({});
    expect(prefilter({ match: 'all', conditions: [{ field: 'industry', op: 'is', value: 'x' }, { field: 'score', op: 'gte', value: 5 }] })).toEqual({ AND: [{ industryId: { in: ['x'] } }] });
    expect(prefilter({ match: 'all', conditions: [{ field: 'tags', op: 'contains', value: 'vi' }] })).toEqual({});
  });
});

describe('analytics days', () => {
  it('finds local midnight in the business time zone', () => {
    expect(zonedMidnight('2026-12-07', 'Asia/Karachi').toISOString()).toBe('2026-12-06T19:00:00.000Z');
    expect(zonedMidnight('2026-07-01', 'Europe/London').toISOString()).toBe('2026-06-30T23:00:00.000Z');
    expect(zonedMidnight('2026-12-07', 'UTC').toISOString()).toBe('2026-12-07T00:00:00.000Z');
  });

  it('lists days and the local date', () => {
    expect(daysBetween('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    expect(localToday('Asia/Karachi', new Date('2026-12-06T20:00:00Z'))).toBe('2026-12-07');
  });

  it('rounds rates and leaves an empty denominator as null', () => {
    expect(rate(1, 3)).toEqual({ count: 1, of: 3, rate: 0.3333 });
    expect(rate(0, 0).rate).toBeNull();
  });
});
