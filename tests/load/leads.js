// Lead table at 1M companies: 20 list requests/s (filters, sorting, paging) and
// 5 searches/s by exact email or phone. Targets: list p95 < 400 ms, search p95 < 150 ms.
import http from 'k6/http';
import { API, CITIES, STATUSES, headers, login, ok, pick } from './lib.js';

const DURATION = __ENV.DURATION || '3m';
// The generator's run id (printed at the end of generate-load-data), for search samples.
const RUN = __ENV.LOAD_RUN;
const COMPANIES = Number(__ENV.LOAD_COMPANIES || 1000000);

export const options = {
  scenarios: {
    list: { executor: 'constant-arrival-rate', rate: 20, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 40, maxVUs: 200, exec: 'list' },
    search: { executor: 'constant-arrival-rate', rate: 5, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 10, maxVUs: 50, exec: 'search' },
  },
  thresholds: {
    'http_req_duration{scenario:list}': ['p(95)<400'],
    'http_req_duration{scenario:search}': ['p(95)<150'],
    http_req_failed: ['rate<0.001'],
  },
};

export function setup() {
  const session = login();
  const industries = http.get(`${API}/industries`, headers(session)).json() || [];
  return { session, industries: (industries.items || industries).map((i) => i.id) };
}

// k6 has no URLSearchParams.
const qs = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

export function list({ session, industries }) {
  const q = {};
  const r = Math.random();
  if (r < 0.3 && industries.length) q.industryId = pick(industries);
  if (r > 0.2 && r < 0.6) q.status = pick(STATUSES);
  if (r > 0.5) q.city = pick(CITIES);
  // One request in ten searches by text (name, domain or city).
  if (Math.random() < 0.1) q.search = pick(['Loadco 4242', 'lahore', 'textile', `lc${RUN}-77`, 'Acme']);
  if (Math.random() < 0.2) q.sort = pick(['name', 'confidence']);
  q.page = String(1 + Math.floor(Math.random() * Math.random() * 20));
  q.pageSize = pick(['25', '50']);
  ok(http.get(`${API}/leads?${qs(q)}`, { ...headers(session), tags: { name: 'GET /leads' } }), 'list');
}

export function search({ session }) {
  const i = 10000 + Math.floor(Math.random() * (COMPANIES - 10000));
  const term = Math.random() < 0.5 ? `info@lc${RUN}-${i}.example` : `+92300${String(i).padStart(7, '0')}`;
  const res = http.get(`${API}/leads?search=${encodeURIComponent(term)}&pageSize=25`, { ...headers(session), tags: { name: 'GET /leads?search' } });
  ok(res, 'search');
}
