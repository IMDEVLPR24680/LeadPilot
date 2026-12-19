import { notFound } from 'next/navigation';
import type { PermissionKey } from '@leadpilot/shared';
import { ComingSoon, RequirePage } from '@/components/page';

/** Placeholder pages for later phases. Each is permission-gated like the real page will be. */
const SECTIONS: Record<string, { title: string; phase: number; permission: PermissionKey; description: string }> = {
  leads: {
    title: 'Leads',
    phase: 2,
    permission: 'leads:read',
    description: 'Categorised, de-duplicated lead database with filters, inline edit, re-categorisation, bulk actions and CSV import/export.',
  },
  sources: {
    title: 'Sources & extraction jobs',
    phase: 2,
    permission: 'sources:read',
    description: 'Licensed provider APIs and polite crawlers, their status (including blocked sources) and job history.',
  },
  templates: {
    title: 'Templates',
    phase: 3,
    permission: 'templates:read',
    description: 'Industry-specific email templates and Meta-approved WhatsApp templates with approval status.',
  },
  campaigns: {
    title: 'Campaigns',
    phase: 3,
    permission: 'campaigns:read',
    description: 'Campaign builder, schedule, throttling, live stats and pause/resume, with automatic pauses on high bounce or complaint rates.',
  },
  conversations: {
    title: 'Conversations',
    phase: 4,
    permission: 'conversations:read',
    description: 'Unified email and WhatsApp inbox run by the CRO agent, with human takeover and the 24-hour window countdown.',
  },
  'qualified-leads': {
    title: 'Qualified leads',
    phase: 4,
    permission: 'crm:read',
    description: 'Leads the CRO agent qualified and handed over, with score, summary and assignment.',
  },
  automation: {
    title: 'Automation rules',
    phase: 5,
    permission: 'automation:read',
    description: 'Event and time triggers with conditions and actions, retries and a dead-letter queue.',
  },
  analytics: {
    title: 'Analytics',
    phase: 5,
    permission: 'analytics:read',
    description: 'Extraction success, delivery, open, click and reply rates, WhatsApp response rate, qualification rate and the conversion funnel.',
  },
};

export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(SECTIONS).map((section) => ({ section }));
}

export default async function SectionPage({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  const s = SECTIONS[section];
  if (!s) notFound();
  return (
    <RequirePage permission={s.permission}>
      <ComingSoon title={s.title} phase={s.phase} description={s.description} />
    </RequirePage>
  );
}
