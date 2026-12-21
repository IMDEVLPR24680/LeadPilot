// Analytics overview with 1M leads and 300k campaign recipients. Requests mix the filters
// staff use (industry, channel, 30 or 90 days), so results are computed, not only served from
// the one-minute cache. Target: p95 < 1.5 s.
import http from 'k6/http';
import { API, headers, login, ok, pick } from './lib.js';

export const options = {
  scenarios: { overview: { executor: 'constant-arrival-rate', rate: 2, timeUnit: '1s', duration: __ENV.DURATION || '3m', preAllocatedVUs: 10, maxVUs: 40 } },
  thresholds: { http_req_duration: ['p(95)<1500'], http_req_failed: ['rate<0.001'] },
};

export function setup() {
  const session = login();
  const res = http.get(`${API}/industries`, headers(session)).json();
  return { session, industries: (res.items || res).map((i) => i.id) };
}

const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

export default function ({ session, industries }) {
  let q = `from=${day(pick([30, 90]))}&to=${day(0)}`;
  if (Math.random() < 0.5) q += `&industryId=${pick(industries)}`;
  if (Math.random() < 0.3) q += `&channel=${pick(['email', 'whatsapp'])}`;
  ok(http.get(`${API}/analytics/overview?${q}`, { ...headers(session), tags: { name: 'GET /analytics/overview' } }), 'overview');
}
