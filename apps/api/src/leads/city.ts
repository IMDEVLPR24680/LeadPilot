import type { Prisma } from '@prisma/client';

/**
 * A city filter that ignores case and still uses the (city, country) index (P6: `mode:
 * 'insensitive'` became ILIKE, which read most of the table at 1M leads). Matches the city as
 * typed, lower case, upper case and title case ("new york" → "New York"), which covers how
 * cities are stored (providers and imports keep their proper names).
 */
export function cityVariants(city: string): string[] {
  const c = city.trim();
  const title = c.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
  return [...new Set([c, c.toLowerCase(), c.toUpperCase(), title])];
}

export function cityFilter(city: string): Prisma.CompanyWhereInput {
  return { city: { in: cityVariants(city) } };
}
