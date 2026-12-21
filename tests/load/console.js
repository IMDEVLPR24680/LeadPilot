// 50 people using the console at once: a mix of the pages staff open most, each followed
// by a few seconds of reading. Targets: p95 < 500 ms, errors < 0.1 %.
import http from 'k6/http';
import { sleep } from 'k6';
import { API, CITIES, headers, login, ok, pick } from './lib.js';

export const options = {
  scenarios: { users: { executor: 'constant-vus', vus: Number(__ENV.VUS || 50), duration: __ENV.DURATION || '5m' } },
  thresholds: { http_req_duration: ['p(95)<500'], http_req_failed: ['rate<0.001'] },
};

export function setup() {
  return { session: login() };
}

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

const PAGES = [
  ['GET /leads', () => `/leads?page=1&pageSize=25`, 30],
  ['GET /leads?city', () => `/leads?city=${encodeURIComponent(pick(CITIES))}&pageSize=25`, 15],
  ['GET /leads/review', () => `/leads/review?page=1&pageSize=25`, 5],
  ['GET /campaigns', () => `/campaigns?page=1&pageSize=25`, 10],
  ['GET /conversations', () => `/conversations?page=1&pageSize=25`, 15],
  ['GET /analytics/overview', () => `/analytics/overview?from=${daysAgo(30)}&to=${today()}`, 10],
  ['GET /analytics/series', () => `/analytics/series?from=${daysAgo(30)}&to=${today()}`, 5],
  ['GET /templates', () => `/templates`, 5],
  ['GET /auth/me', () => `/auth/me`, 5],
];
const TOTAL = PAGES.reduce((n, p) => n + p[2], 0);
// One threshold per page, so the summary shows which page is slow (the overall target stays above).
for (const [name] of PAGES) options.thresholds[`http_req_duration{name:${name}}`] = ['p(95)<5000'];

export default function ({ session }) {
  let r = Math.random() * TOTAL;
  const [name, path] = PAGES.find((p) => (r -= p[2]) < 0) || PAGES[0];
  ok(http.get(`${API}${path()}`, { ...headers(session), tags: { name } }), name);
  sleep(1 + Math.random() * 3);
}
