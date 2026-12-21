// Shared helpers for the k6 load tests (docs/load-test-results.md).
// Run with the grafana/k6 image; see README.md in this folder.
import http from 'k6/http';
import { check, fail } from 'k6';

export const BASE = (__ENV.BASE_URL || 'http://host.docker.internal:4000').replace(/\/$/, '');
export const API = `${BASE}/api/v1`;

/**
 * Signs in once (k6 setup) and returns the cookie and CSRF headers every virtual user reuses.
 * The account must not need 2FA: the Campaign Manager demo account by default.
 */
export function login() {
  const email = __ENV.LOAD_USER || 'campaigns@leadpilot.local';
  const password = __ENV.LOAD_PASSWORD;
  if (!password) fail('Set LOAD_PASSWORD (the demo password from .env)');
  const res = http.post(`${API}/auth/login`, JSON.stringify({ email, password }), { headers: { 'content-type': 'application/json' } });
  if (res.status !== 200 || res.json('status') !== 'ok') fail(`login failed: ${res.status} ${res.body}`);
  const jar = {};
  for (const [name, cookies] of Object.entries(res.cookies)) jar[name] = cookies[0].value;
  return {
    cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '),
    csrf: jar.lp_csrf,
  };
}

export function headers(session, extra = {}) {
  return { headers: { cookie: session.cookie, 'x-csrf-token': session.csrf, 'content-type': 'application/json', ...extra } };
}

export function ok(res, name) {
  return check(res, { [`${name} 2xx`]: (r) => r.status >= 200 && r.status < 300 });
}

export const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
export const CITIES = ['Karachi', 'Lahore', 'Faisalabad', 'Dubai', 'Riyadh', 'London', 'Manchester', 'Berlin', 'Toronto', 'New York', 'Austin', 'Sydney'];
export const STATUSES = ['new', 'active', 'contacted', 'qualified', 'review'];
