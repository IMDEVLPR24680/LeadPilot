/**
 * Idempotent seed: permissions, system roles, industries, staff groups,
 * security settings, dev users (one per role) and fake companies.
 *
 * Re-running is safe. It adds what is missing and keeps admin edits, except
 * that Super Admin is always re-synced to hold every permission.
 *
 * With NODE_ENV=production (staging and production, run by every deploy's migrate task) it
 * seeds reference data only: permissions, roles, industries and groups, settings, consent
 * rules, opt-out keywords, starter templates and the switched-off example rules. No demo
 * users, fake companies, dev sending domain or mock WhatsApp number, and the placeholder
 * knowledge base is added unapproved, so the agent can't use it. The first Super Admin is
 * created from SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD (Secrets Manager) only while there is
 * none, and must change the password at first sign-in.
 */
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { createHash } from 'node:crypto';
import {
  ALL_PERMISSIONS,
  DEFAULT_CONSENT_RULES,
  DEFAULT_ESCALATION_WORDS,
  DEFAULT_WEIGHTS,
  PLACEHOLDER_KNOWLEDGE,
  DEFAULT_OPT_OUT_KEYWORDS,
  DEFAULT_SECURITY_SETTINGS,
  normaliseOptOutText,
  INDUSTRY_SEED,
  PERMISSION_DESCRIPTIONS,
  SYSTEM_ROLE_DEFINITIONS,
} from '@leadpilot/shared';
import { getEnv } from '../src/config/env';
import { FieldCrypto } from '../src/common/crypto/field-crypto';
import { createAppPrisma } from '../src/prisma/prisma.extension';

const env = getEnv();
const PRODUCTION = env.NODE_ENV === 'production';

const crypto = new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY);
const base = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
const prisma = createAppPrisma(base, crypto);

const ARGON = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Permission keys added since the last seed run (granted to system roles below). */
const newPermissionKeys = new Set<string>();

async function seedPermissions() {
  const known = new Set((await prisma.permission.findMany({ select: { key: true } })).map((p) => p.key));
  for (const key of ALL_PERMISSIONS) {
    if (!known.has(key)) newPermissionKeys.add(key);
    const [resource, action] = key.split(':') as [string, string];
    await prisma.permission.upsert({
      where: { key },
      create: { key, resource, action, description: PERMISSION_DESCRIPTIONS[key] ?? null },
      update: { description: PERMISSION_DESCRIPTIONS[key] ?? null },
    });
  }
  return new Map((await prisma.permission.findMany()).map((p) => [p.key, p.id]));
}

async function seedRoles(permIds: Map<string, string>) {
  const roles = new Map<string, string>();
  for (const def of SYSTEM_ROLE_DEFINITIONS) {
    const existing = await prisma.role.findUnique({ where: { slug: def.slug } });
    const role =
      existing ??
      (await prisma.role.create({
        data: { slug: def.slug, name: def.name, description: def.description, dataScope: def.dataScope, isSystem: true },
      }));
    roles.set(def.slug, role.id);

    // New role: default grants. Super Admin: always every permission. Other existing
    // roles get only permissions new in this release, so an admin's removals stick.
    const isFull = !existing || def.slug === 'super_admin';
    const wanted = isFull ? def.permissions : def.permissions.filter((k) => newPermissionKeys.has(k));
    if (wanted.length) {
      const have = new Set(
        (await prisma.rolePermission.findMany({ where: { roleId: role.id }, select: { permissionId: true } })).map((r) => r.permissionId),
      );
      const missing = wanted.map((k) => permIds.get(k)!).filter((id) => id && !have.has(id));
      if (missing.length) {
        await prisma.rolePermission.createMany({ data: missing.map((permissionId) => ({ roleId: role.id, permissionId })) });
      }
    }
  }
  return roles;
}

async function seedIndustriesAndGroups() {
  const industries = new Map<string, string>();
  for (const ind of INDUSTRY_SEED) {
    const row = await prisma.industry.upsert({
      where: { slug: ind.slug },
      create: { name: ind.name, slug: ind.slug, keywords: [...ind.keywords] },
      update: {},
    });
    industries.set(ind.slug, row.id);
    const groupName = `${ind.name} Sales`;
    if (!(await prisma.group.findUnique({ where: { name: groupName } }))) {
      await prisma.group.create({
        data: { name: groupName, description: `Sales staff for ${ind.name} leads`, industryId: row.id },
      });
    }
  }
  return industries;
}

async function seedSecuritySettings() {
  if (!(await prisma.securitySetting.findUnique({ where: { key: 'security' } }))) {
    await prisma.securitySetting.create({ data: { key: 'security', value: DEFAULT_SECURITY_SETTINGS } });
  }
}

async function seedUser(email: string, name: string, roleId: string, password: string, groupName?: string) {
  const emailHash = crypto.blindIndex(email);
  const existing = await prisma.user.findUnique({ where: { emailHash } });
  if (existing) return existing;
  const group = groupName ? await prisma.group.findUnique({ where: { name: groupName } }) : null;
  return prisma.user.create({
    data: {
      email: email.toLowerCase(),
      emailHash,
      name,
      roleId,
      passwordHash: await argon2.hash(password, ARGON),
      groups: group ? { create: [{ groupId: group.id }] } : undefined,
    },
  });
}

async function seedUsers(roles: Map<string, string>) {
  // `||` so an empty variable (e.g. from docker compose) falls back too.
  const demo = process.env.SEED_DEMO_PASSWORD || 'ChangeMe!Demo2026';
  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@leadpilot.local';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'ChangeMe!Admin2026';
  await seedUser(adminEmail, 'Super Admin', roles.get('super_admin')!, adminPassword);
  await seedUser('ops.admin@leadpilot.local', 'Ops Admin', roles.get('admin')!, demo);
  await seedUser('campaigns@leadpilot.local', 'Campaign Manager', roles.get('campaign_manager')!, demo);
  await seedUser('sales.textile@leadpilot.local', 'Textile Sales Rep', roles.get('sales_staff')!, demo, 'Textile Sales');
  await seedUser('sales.textile2@leadpilot.local', 'Textile Sales Rep 2', roles.get('sales_staff')!, demo, 'Textile Sales');
  await seedUser('sales.it@leadpilot.local', 'IT Sales Rep', roles.get('sales_staff')!, demo, 'IT Sales');
  await seedUser('viewer@leadpilot.local', 'Read-only Viewer', roles.get('viewer')!, demo);
}

/** Fake companies on the reserved `.example` TLD, so nothing here is a real business. */
async function seedCompanies(industries: Map<string, string>) {
  let source = await prisma.source.findFirst({ where: { name: 'Seed data (fake)' } });
  source ??= await prisma.source.create({
    data: { name: 'Seed data (fake)', type: 'provider_api', status: 'paused', robotsOk: true },
  });

  const cities: [string, string, string][] = [
    ['Karachi', 'PK', '+9221'],
    ['Lahore', 'PK', '+9242'],
    ['Islamabad', 'PK', '+9251'],
    ['Dubai', 'AE', '+9714'],
  ];
  const names: Record<string, string[]> = {
    textile: ['Indus Loom Works', 'Crescent Yarn Co', 'Saffron Denim Mills', 'Ravi Knitwear', 'Bluewater Fabrics', 'Harbor Garments'],
    medical: ['Clifton Diagnostics', 'Shifa Surgical Supply', 'Northstar Clinic', 'Gulberg Pharma', 'CarePoint Labs', 'Medline Hospital'],
    it: ['Byteforge Solutions', 'Cloudnine Tech', 'Pixelbridge Digital', 'Stackline Software', 'Nimbus IT Services', 'Codehive Labs'],
    retail: ['Metro Mart', 'Bazaar Outlet', 'Urban Boutique', 'Daily Fresh Supermarket', 'Kiosk Corner Stores', 'Spark Electronics Shop'],
  };

  let n = 0;
  for (const [slug, list] of Object.entries(names)) {
    for (const [i, name] of list.entries()) {
      const [city, country, prefix] = cities[(i + n) % cities.length]!;
      const domain = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.example`;
      const dedupeHash = sha256(`domain:${domain}`);
      if (await prisma.company.findUnique({ where: { dedupeHash } })) continue;
      const phone = `${prefix}${String(5550000 + n * 37).padStart(7, '0')}`;
      const email = `info@${domain}`;
      const company = await prisma.company.create({
        data: {
          name,
          normalizedName: name.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim(),
          website: `https://${domain}`,
          domain,
          phoneE164: phone,
          phoneHash: crypto.blindIndex(phone),
          email,
          emailHash: crypto.blindIndex(email),
          city,
          country,
          industryId: industries.get(slug)!,
          industryConfidence: 0.95,
          categoryMethod: 'rule',
          categoryReason: 'Seed data',
          lastSeenAt: new Date(),
          sourceId: source.id,
          sourceType: 'provider_api',
          sourceUrl: `https://${domain}`,
          lawfulBasis: 'legitimate_interest',
          dedupeHash,
          status: 'new',
        },
      });
      // Created on its own (not as a nested write) so the encryption extension sees it.
      await prisma.contact.create({
        data: {
          companyId: company.id,
          name: `Contact at ${name}`,
          role: 'Owner',
          email: `owner@${domain}`,
          emailHash: crypto.blindIndex(`owner@${domain}`),
        },
      });
      n++;
    }
  }
  return n;
}

/** Discovery source (Google Places, place IDs only) and a paused directory-crawler template. */
async function seedSources() {
  const defs = [
    {
      name: 'Google Places (discovery)',
      type: 'provider_api' as const,
      connector: 'places_discovery' as const,
      baseUrl: 'https://places.googleapis.com',
      status: 'active' as const,
      config: {},
      defaultQuery: { text: 'textile companies', city: 'Karachi', country: 'PK', maxResults: 20 },
    },
    {
      name: 'Business directory (template)',
      type: 'crawler' as const,
      connector: 'directory_crawler' as const,
      baseUrl: 'https://directory.example',
      status: 'paused' as const,
      config: {
        startUrls: ['https://directory.example/textiles'],
        itemSelector: '.listing',
        nameSelector: '.listing-name',
        websiteSelector: 'a.listing-website',
        phoneSelector: '.listing-phone',
        nextPageSelector: 'a.next',
        maxPages: 3,
      },
      defaultQuery: { text: 'textile', city: 'Karachi', country: 'PK', maxResults: 20 },
    },
  ];
  for (const d of defs) {
    if (await prisma.source.findFirst({ where: { name: d.name } })) continue;
    await prisma.source.create({ data: d });
  }
}

/**
 * Phase 3: placeholder sending identity (real sends refuse it until an admin saves
 * real values), a dev sending domain and WhatsApp number, consent rules, opt-out
 * keywords and one starter template per industry plus a WhatsApp follow-up.
 */
async function seedMessaging(industries: Map<string, string>) {
  // The dev sending domain and mock WhatsApp number exist only outside production; there the
  // admin adds the real ones in Sending settings.
  let domain = await prisma.sendingDomain.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!PRODUCTION) domain ??= await prisma.sendingDomain.create({ data: { domain: 'mail.leadpilot.test', provider: 'smtp' } });
  let wa = await prisma.waNumber.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!PRODUCTION) {
    wa ??= await prisma.waNumber.create({
      data: { phoneNumberId: 'mock-phone-number-id', displayNumber: '+15550100001', verifiedName: 'LeadPilot Demo', qualityRating: 'GREEN' },
    });
  }
  if (!(await prisma.sendingSettings.findUnique({ where: { id: 1 } }))) {
    await prisma.sendingSettings.create({
      data: {
        id: 1,
        senderName: 'LeadPilot Team (placeholder)',
        companyName: 'Your Company (placeholder)',
        physicalAddress: 'Your postal address (placeholder: set it in Sending settings)',
        fromLocalPart: 'hello',
        waClickToChat: wa?.displayNumber ?? null,
        defaultDomainId: domain?.id ?? null,
        defaultWaNumberId: wa?.id ?? null,
      },
    });
  }
  for (const r of DEFAULT_CONSENT_RULES) {
    await prisma.consentRule.upsert({
      where: { country_channel: { country: r.country, channel: r.channel } },
      create: r,
      update: {},
    });
  }
  for (const k of DEFAULT_OPT_OUT_KEYWORDS) {
    const keyword = normaliseOptOutText(k.keyword);
    await prisma.optOutKeyword.upsert({ where: { keyword }, create: { keyword, language: k.language }, update: {} });
  }

  const emailBody = [
    'Hi {{first_name_or_team}},',
    '',
    '{{one_line_personalisation}}',
    '',
    'We help {{industry}} businesses in {{city}} with [edit: what you offer, in one line]. [edit: one true proof point, or delete this].',
    '',
    'Would a 15-minute call next week be useful? If WhatsApp is easier: {{whatsapp_link}}',
    '',
    '{{sender_name}}',
  ].join('\n');
  for (const ind of INDUSTRY_SEED) {
    const name = `${ind.name} intro`;
    if (await prisma.template.findFirst({ where: { name, channel: 'email' } })) continue;
    await prisma.template.create({
      data: {
        channel: 'email',
        industryId: industries.get(ind.slug) ?? null,
        name,
        subject: '{{industry}}-specific idea for {{company_name}}',
        body: emailBody,
        variables: ['first_name_or_team', 'one_line_personalisation', 'industry', 'city', 'whatsapp_link', 'sender_name', 'company_name'],
        personalise: true,
      },
    });
  }
  if (!(await prisma.template.findFirst({ where: { channel: 'whatsapp', waTemplateName: 'leadpilot_followup' } }))) {
    await prisma.template.create({
      data: {
        channel: 'whatsapp',
        name: 'WhatsApp follow-up',
        body: 'Hello {{first_name_or_team}}, thanks for connecting with {{sender_company}} on WhatsApp. Would a short call this week help to see how we could support {{company_name}}?',
        variables: ['first_name_or_team', 'sender_company', 'company_name'],
        waTemplateName: 'leadpilot_followup',
        waLanguage: 'en',
        waCategory: 'marketing',
      },
    });
  }
}

/** Phase 4: CRO agent settings (review mode) and an approved placeholder knowledge base. */
async function seedCro() {
  if (!(await prisma.croSettings.findUnique({ where: { id: 1 } }))) {
    await prisma.croSettings.create({ data: { id: 1, weights: DEFAULT_WEIGHTS, escalationWords: [...DEFAULT_ESCALATION_WORDS] } });
  }
  if (!(await prisma.knowledgeItem.count())) {
    // Approved in dev so the agent works out of the box; in production an admin replaces the
    // placeholders with real facts and approves them (go-live checklist).
    await prisma.knowledgeItem.createMany({ data: PLACEHOLDER_KNOWLEDGE.map((k) => ({ ...k, approved: !PRODUCTION, approvedAt: PRODUCTION ? null : new Date() })) });
  }
}

/** Phase 5: platform settings and three example rules. Rules start switched off (decision 1.3). */
async function seedAutomation() {
  if (!(await prisma.appSettings.findUnique({ where: { id: 1 } }))) await prisma.appSettings.create({ data: { id: 1 } });
  if (await prisma.automationRule.count()) return;
  const wa = await prisma.template.findFirst({ where: { channel: 'whatsapp', waTemplateName: 'leadpilot_followup' }, select: { id: true } });
  const rules = [
    {
      name: 'No reply in 3 days: WhatsApp follow-up',
      description: 'The brief’s example rule. Contacts without a WhatsApp opt-in are skipped and logged, never messaged.',
      triggerType: 'event' as const,
      triggerConfig: { event: 'lead.no_response', days: 3, channel: 'email' },
      conditionsJson: { match: 'all', conditions: [] },
      actionsJson: wa ? [{ type: 'send_template', channel: 'whatsapp', templateId: wa.id }] : [],
    },
    {
      name: 'Tag hot leads on handover',
      description: 'When the CRO agent hands a lead over with a score of 85 or more, tag it “hot”.',
      triggerType: 'event' as const,
      triggerConfig: { event: 'lead.qualified' },
      conditionsJson: { match: 'all', conditions: [{ field: 'score', op: 'gte', value: 85 }] },
      actionsJson: [{ type: 'tag', add: ['hot'], remove: [] }],
    },
    {
      name: 'Tag leads who click',
      description: 'Anyone who clicks a link in an email gets the “engaged” tag, for filtering and later rules.',
      triggerType: 'event' as const,
      triggerConfig: { event: 'email.clicked' },
      conditionsJson: { match: 'all', conditions: [] },
      actionsJson: [{ type: 'tag', add: ['engaged'], remove: [] }],
    },
  ];
  for (const r of rules) if (r.actionsJson.length) await prisma.automationRule.create({ data: { ...r, active: false } });
}

/**
 * Production: the first Super Admin, only while there is none. The password comes from Secrets
 * Manager (generated by infra/scripts/init-secrets.mjs) and must be changed at first sign-in;
 * 2FA enrolment is required for the role.
 *
 * Break-glass (docs/runbook.md): with SEED_BREAK_GLASS=yes it adds a Super Admin for an address
 * that isn't a user yet, even though others exist. Only someone who can edit the app secret and
 * run ECS tasks can do this; the new user is recorded in audit_logs.
 */
async function seedFirstAdmin(roles: Map<string, string>) {
  const superAdmin = roles.get('super_admin')!;
  const breakGlass = process.env.SEED_BREAK_GLASS === 'yes';
  if (!breakGlass && (await prisma.user.count({ where: { roleId: superAdmin } }))) return 'already exists';
  const email = process.env.SEED_ADMIN_EMAIL?.trim() ?? '';
  if (breakGlass && email && (await prisma.user.findUnique({ where: { emailHash: crypto.blindIndex(email) } }))) {
    console.warn('Break-glass: that address is already a user. Use a new address, or reset the existing account from the console.');
    return 'not created';
  }
  const password = process.env.SEED_ADMIN_PASSWORD ?? '';
  if (!email || password.length < 16 || email.endsWith('@leadpilot.local')) {
    console.warn('No Super Admin yet: set SEED_ADMIN_EMAIL (a real address) and SEED_ADMIN_PASSWORD (16+ characters) in the app secret, then run the migrate task again.');
    return 'not created';
  }
  const user = await seedUser(email, 'Super Admin', superAdmin, password);
  await prisma.user.update({ where: { id: user.id }, data: { mustChangePassword: true } });
  return breakGlass ? 'created (break-glass)' : 'created';
}

async function main() {
  const permIds = await seedPermissions();
  const roles = await seedRoles(permIds);
  const industries = await seedIndustriesAndGroups();
  await seedSecuritySettings();
  if (!PRODUCTION) await seedSources();
  await seedMessaging(industries);
  await seedCro();
  await seedAutomation();
  if (PRODUCTION) {
    const admin = await seedFirstAdmin(roles);
    console.warn(`Seed complete (production): ${permIds.size} permissions, ${roles.size} roles, ${industries.size} industries; first Super Admin ${admin}.`);
    return;
  }
  await seedUsers(roles);
  const companies = await seedCompanies(industries);
  console.warn(`Seed complete: ${permIds.size} permissions, ${roles.size} roles, ${industries.size} industries, ${companies} new companies.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => base.$disconnect());
