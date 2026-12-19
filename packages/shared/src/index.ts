export * from './permissions';
export * from './roles';
export * from './schemas';
export * from './leads';
export * from './messaging';
export * from './cro';
export * from './automation';

export const INDUSTRY_SEED = [
  { name: 'Textile', slug: 'textile', keywords: ['textile', 'fabric', 'garment', 'apparel', 'yarn', 'denim', 'knitwear', 'weaving'] },
  { name: 'Medical', slug: 'medical', keywords: ['hospital', 'clinic', 'pharma', 'medical', 'diagnostic', 'surgical', 'healthcare', 'laboratory'] },
  { name: 'IT', slug: 'it', keywords: ['software', 'it services', 'technology', 'cloud', 'saas', 'web development', 'it solutions', 'digital'] },
  { name: 'Retail', slug: 'retail', keywords: ['retail', 'store', 'shop', 'mart', 'supermarket', 'outlet', 'boutique', 'ecommerce'] },
] as const;

/** Cookie names shared by the API and the web console. */
export const COOKIES = {
  access: 'lp_at',
  refresh: 'lp_rt',
  csrf: 'lp_csrf',
} as const;

export const CSRF_HEADER = 'x-csrf-token';
export const API_PREFIX = '/api/v1';
