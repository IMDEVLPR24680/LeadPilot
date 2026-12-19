import { autoPauseReason } from './campaign-metrics.service';
import { isQualityDowngrade } from './channels.service';
import { acceptablePersonalisation } from './composer.service';
import { windowExpiry, windowOpen } from './conversations.service';
import { inSendWindow } from './dispatcher.service';

describe('WhatsApp 24-hour window', () => {
  const received = new Date('2026-12-19T10:00:00Z');
  it('lasts 24 hours from the last inbound message', () => {
    expect(windowExpiry(received).toISOString()).toBe('2026-12-20T10:00:00.000Z');
  });
  it('is open before expiry and closed at and after it', () => {
    const c = { waWindowExpiresAt: windowExpiry(received) };
    expect(windowOpen(c, new Date('2026-12-20T09:59:59Z'))).toBe(true);
    expect(windowOpen(c, new Date('2026-12-20T10:00:00Z'))).toBe(false);
    expect(windowOpen({ waWindowExpiresAt: null }, received)).toBe(false);
  });
});

describe('send window', () => {
  const weekdays9to17 = { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 };
  it('uses the campaign time zone', () => {
    // Friday 2026-12-18 04:30 UTC = 09:30 in Karachi (UTC+5)
    const t = new Date('2026-12-18T04:30:00Z');
    expect(inSendWindow(weekdays9to17, 'Asia/Karachi', t)).toBe(true);
    expect(inSendWindow(weekdays9to17, 'UTC', t)).toBe(false);
  });
  it('excludes the end hour and days off', () => {
    expect(inSendWindow(weekdays9to17, 'UTC', new Date('2026-12-18T16:59:00Z'))).toBe(true);
    expect(inSendWindow(weekdays9to17, 'UTC', new Date('2026-12-18T17:00:00Z'))).toBe(false);
    expect(inSendWindow(weekdays9to17, 'UTC', new Date('2026-12-19T10:00:00Z'))).toBe(false); // Saturday
  });
  it('no window means any time', () => {
    expect(inSendWindow(null, 'UTC', new Date('2026-12-19T03:00:00Z'))).toBe(true);
  });
});

describe('auto-pause', () => {
  it('bounce rate over 5%, judged after 20 sends', () => {
    expect(autoPauseReason({ sent: 19, bounced: 5, complained: 0 })).toBeNull();
    expect(autoPauseReason({ sent: 20, bounced: 1, complained: 0 })).toBeNull(); // exactly 5% is not over
    expect(autoPauseReason({ sent: 20, bounced: 2, complained: 0 })).toMatch(/Bounce rate 10\.0%/);
  });
  it('complaint rate over 0.1%, from the first send', () => {
    expect(autoPauseReason({ sent: 1000, bounced: 0, complained: 1 })).toBeNull(); // 0.1% exactly
    expect(autoPauseReason({ sent: 999, bounced: 0, complained: 1 })).toMatch(/Complaint rate/);
    expect(autoPauseReason({ sent: 5, bounced: 0, complained: 1 })).toMatch(/Complaint rate 20\.00%/);
  });
  it('nothing sent, nothing to judge', () => {
    expect(autoPauseReason({ sent: 0, bounced: 0, complained: 0 })).toBeNull();
  });
});

describe('WhatsApp quality', () => {
  it.each([
    ['GREEN', 'YELLOW', true],
    ['YELLOW', 'RED', true],
    ['GREEN', 'RED', true],
    ['RED', 'GREEN', false],
    ['GREEN', 'GREEN', false],
    ['GREEN', 'UNKNOWN', false],
    ['UNKNOWN', 'YELLOW', true],
  ])('%s → %s downgrade: %s', (from, to, down) => {
    expect(isQualityDowngrade(from, to)).toBe(down);
  });
});

describe('personalisation line checks', () => {
  it.each([
    ['I’m reaching out to a few textile businesses in Karachi.', true],
    ['Your mill could save 20% on dyeing costs.', false],
    ['Get a free audit today.', false],
    ['See https://example.com.', false],
    ['First sentence. Second sentence.', false],
    ['No full stop', false],
    ['Exclusive discount for Karachi firms!', false],
  ])('%s → %s', (line, ok) => {
    expect(acceptablePersonalisation(line) !== null).toBe(ok);
  });
});
