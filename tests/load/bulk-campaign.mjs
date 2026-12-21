// Bulk campaign load: one large launch, then many campaigns sending side by side.
// Node 20+, run from the repo root against an API and worker using DRY_RUN=true and mock
// providers (README.md in this folder). Nothing reaches a real inbox.
//
//   LOAD_PASSWORD=... node tests/load/bulk-campaign.mjs
//
// 1. Launches one email campaign to new/active leads in Karachi, Lahore and Faisalabad
//    (about 135k at 1M leads) and times the launch (building the recipient list).
// 2. Launches one campaign per remaining city, each at the highest throttle (60/min).
// 3. Lets them send for SEND_MINUTES, then pauses every campaign it started.
// Then check-campaigns.sql measures queue lag and duplicate sends for the run.
//
// The sending domain's hourly and daily caps (Sending settings) are shared by every campaign and
// start low for domain warm-up (20/h, 100/day in the seed). Raise them on the load database
// first, as for a warmed-up domain, or the dispatcher correctly sends nothing:
//   UPDATE sending_domains SET hourly_cap = 100000, daily_cap = 1000000;
const BASE = (process.env.BASE_URL || 'http://localhost:4000').replace(/\/$/, '');
const API = `${BASE}/api/v1`;
const RUN = process.env.CAMPAIGN_RUN || `bulk${Date.now().toString(36)}`;
const SEND_MINUTES = Number(process.env.SEND_MINUTES || 12);
const BIG = ['Karachi', 'Lahore', 'Faisalabad'];
const OTHERS = ['Dubai', 'Riyadh', 'London', 'Manchester', 'Berlin', 'Toronto', 'New York', 'Austin', 'Sydney'];

let cookie = '';
let csrf = '';

async function call(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function login() {
  const password = process.env.LOAD_PASSWORD;
  if (!password) throw new Error('Set LOAD_PASSWORD (the demo password from .env)');
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: process.env.LOAD_USER || 'campaigns@leadpilot.local', password }),
  });
  if (!res.ok) throw new Error(`login failed: ${res.status}`);
  const jar = Object.fromEntries(res.headers.getSetCookie().map((c) => c.split(';')[0].split('=')));
  cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  csrf = jar.lp_csrf;
}

const log = (...a) => process.stdout.write(`${new Date().toISOString()} ${a.join(' ')}\n`);

async function launch(name, cities, templateId, sendingDomainId) {
  const c = await call('POST', '/campaigns', {
    name: `[load] ${RUN} ${name}`,
    channel: 'email',
    templateId,
    sendingDomainId,
    audience: { cities, statuses: ['new', 'active'], excludeContactedDays: 0 },
    throttle: { perMinute: 60, perDay: 10000 },
  });
  const t0 = Date.now();
  const launched = await call('POST', `/campaigns/${c.id}/launch`);
  return { id: c.id, ms: Date.now() - t0, total: launched.stats.total, pending: launched.stats.pending };
}

async function main() {
  await login();
  const templates = await call('GET', '/templates');
  const template = (templates.items ?? templates).find((t) => t.channel === 'email' && t.active);
  const domains = await call('GET', '/channels/domains');
  const domain = (domains.items ?? domains)[0];
  if (!template || !domain) throw new Error('Needs an active email template and a sending domain (run the seed)');
  log(`run ${RUN}: template "${template.name}", domain ${domain.domain}`);

  const started = [];
  const big = await launch('3 cities', BIG, template.id, domain.id);
  started.push(big.id);
  log(`big launch: ${big.total} recipients (${big.pending} to send) built in ${big.ms} ms`);

  for (const city of OTHERS) {
    const r = await launch(city, [city], template.id, domain.id);
    started.push(r.id);
    log(`${city}: ${r.total} recipients in ${r.ms} ms`);
  }

  log(`${started.length} campaigns sending; waiting ${SEND_MINUTES} min`);
  await new Promise((r) => setTimeout(r, SEND_MINUTES * 60_000));
  await login(); // the access token lasts 15 minutes
  for (const id of started) await call('POST', `/campaigns/${id}/pause`).catch((e) => log(`pause ${id}: ${e.message}`));
  log(`paused. Now: psql -v run=${RUN} -f tests/load/check-campaigns.sql`);
}

main().catch((e) => {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
});
