// WhatsApp (Meta) delivery webhooks at 200 events/s for 10 minutes, each signed with the
// app secret like Meta does. One in ten is sent twice (providers retry), to prove
// duplicates are stored once. Target: p95 < 200 ms, no errors.
// Afterwards, check-webhooks.sql compares what was sent with what was stored.
import http from 'k6/http';
import crypto from 'k6/crypto';
import { BASE, ok } from './lib.js';

const SECRET = __ENV.META_APP_SECRET;
const RUN = __ENV.WEBHOOK_RUN || `${Date.now()}`;

export const options = {
  scenarios: {
    events: { executor: 'constant-arrival-rate', rate: Number(__ENV.RATE || 200), timeUnit: '1s', duration: __ENV.DURATION || '10m', preAllocatedVUs: 100, maxVUs: 400 },
  },
  thresholds: { http_req_duration: ['p(95)<200'], http_req_failed: ['rate<0.001'] },
};

function payload(id) {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{
      id: 'load-waba',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '15550000000', phone_number_id: 'load-number' },
          statuses: [{ id: `wamid.load-${RUN}-${id}`, status: 'delivered', timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: '923000000000' }],
        },
      }],
    }],
  });
}

function post(body) {
  const sig = crypto.hmac('sha256', SECRET, body, 'hex');
  return http.post(`${BASE}/api/v1/webhooks/whatsapp`, body, {
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${sig}` },
    tags: { name: 'POST /webhooks/whatsapp' },
  });
}

export default function () {
  // Unique per iteration across VUs.
  const id = `${__VU}-${__ITER}`;
  const body = payload(id);
  ok(post(body), 'webhook');
  if (__ITER % 10 === 0) ok(post(body), 'webhook retry');
}

export function setup() {
  if (!SECRET) throw new Error('Set META_APP_SECRET (the same value the API uses)');
  return {};
}
