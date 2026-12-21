#!/usr/bin/env node
/**
 * Fills the app secret of one environment (leadpilot/<env>/app in Secrets Manager) with
 * freshly generated keys, on the admin's machine, so no key passes through Terraform, CI or chat.
 *
 *   node infra/scripts/init-secrets.mjs staging
 *   node infra/scripts/init-secrets.mjs production
 *
 * Needs the AWS CLI signed in to the account (an admin role). It only ADDS keys that are
 * missing and never replaces one: replacing DATA_ENCRYPTION_KEY or BLIND_INDEX_KEY would make
 * every encrypted column unreadable. To rotate a key, follow docs/runbook.md.
 *
 * Keys the owner supplies (SEED_ADMIN_EMAIL, the first Super Admin's address, before the first
 * deploy; ANTHROPIC_API_KEY, GOOGLE_PLACES_API_KEY, META_ACCESS_TOKEN, META_APP_SECRET before
 * go-live) are created empty; set them in the AWS console (Secrets Manager →
 * leadpilot/<env>/app → Retrieve secret value → Edit).
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const env = process.argv[2];
if (!['staging', 'production'].includes(env)) {
  console.error('Usage: node infra/scripts/init-secrets.mjs <staging|production>');
  process.exit(1);
}
const secretId = `leadpilot/${env}/app`;
const region = process.env.AWS_REGION ?? 'eu-west-1';
const aws = (...args) => execFileSync('aws', [...args, '--region', region, '--output', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const b64 = (n) => randomBytes(n).toString('base64');
const url = (n) => randomBytes(n).toString('base64url');
const generated = {
  JWT_ACCESS_SECRET: () => b64(48),
  JWT_CHALLENGE_SECRET: () => b64(48),
  DATA_ENCRYPTION_KEY: () => b64(32),
  BLIND_INDEX_KEY: () => b64(32),
  INTERNAL_SERVICE_TOKEN: () => url(36),
  TRACKING_SECRET: () => url(32),
  META_VERIFY_TOKEN: () => url(24),
  // The first Super Admin's password: read it once in the console, then change it at first sign-in.
  SEED_ADMIN_PASSWORD: () => url(24),
};
const provided = ['SEED_ADMIN_EMAIL', 'ANTHROPIC_API_KEY', 'GOOGLE_PLACES_API_KEY', 'META_ACCESS_TOKEN', 'META_APP_SECRET'];

try {
  aws('secretsmanager', 'describe-secret', '--secret-id', secretId);
} catch {
  console.error(`${secretId} not found in ${region}: run terraform apply for ${env} first (docs/deployment.md), and check the AWS CLI is signed in to the right account.`);
  process.exit(1);
}

// The secret exists; it has no value until the first run of this script.
let current = {};
try {
  current = JSON.parse(JSON.parse(aws('secretsmanager', 'get-secret-value', '--secret-id', secretId)).SecretString || '{}');
} catch (err) {
  if (!String(err.stderr ?? err).includes('ResourceNotFoundException')) throw err;
}

const added = [];
const next = { ...current };
for (const [key, make] of Object.entries(generated)) {
  if (!next[key]) {
    next[key] = make();
    added.push(key);
  }
}
for (const key of provided) {
  if (next[key] === undefined) {
    next[key] = '';
    added.push(`${key} (empty: fill in before go-live)`);
  }
}

if (!added.length) {
  console.log(`${secretId}: every key is already set; nothing changed.`);
  process.exit(0);
}
aws('secretsmanager', 'put-secret-value', '--secret-id', secretId, '--secret-string', JSON.stringify(next));
console.log(`${secretId}: added ${added.join(', ')}.`);
console.log('Values were not printed. Keys already present were left unchanged.');
