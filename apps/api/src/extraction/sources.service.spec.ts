import { BadRequestException } from '@nestjs/common';
import { assertValidCron, lastFireTime } from './sources.service';
import { slugify } from '../industries/industries.module';

describe('schedules', () => {
  it('finds the last fire time at or before now (UTC)', () => {
    // Mondays 03:00 UTC; 2026-12-19 is a Saturday.
    expect(lastFireTime('0 3 * * 1', new Date('2026-12-19T10:00:00Z')).toISOString()).toBe('2026-12-14T03:00:00.000Z');
    expect(lastFireTime('0 3 * * 1', new Date('2026-12-14T03:00:00Z')).toISOString()).toBe('2026-12-14T03:00:00.000Z');
  });

  it('rejects invalid cron expressions', () => {
    expect(() => assertValidCron('every monday')).toThrow(BadRequestException);
    expect(() => assertValidCron('0 3 * * 1')).not.toThrow();
    expect(() => assertValidCron(null)).not.toThrow();
  });
});

describe('slugify', () => {
  it('makes stable slugs', () => {
    expect(slugify('Food & Beverage')).toBe('food-beverage');
    expect(slugify('  Café Équipement ')).toBe('cafe-equipement');
    expect(slugify('!!!')).toBe('');
  });
});
