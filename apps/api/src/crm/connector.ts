import { randomUUID } from 'node:crypto';
import type { CrmStageValue } from '@leadpilot/shared';

/** What a lead looks like to an external CRM (HubSpot, Zoho, Salesforce adapters plug in here). */
export interface PushLead {
  id: string;
  companyName: string;
  website: string | null;
  industry: string | null;
  city: string | null;
  country: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  score: number | null;
  summary: string | null;
  stage: CrmStageValue;
  ownerEmail: string | null;
}

export interface CrmConnector {
  readonly kind: string;
  pushLead(lead: PushLead): Promise<{ externalId: string }>;
  updateStage(externalId: string, stage: CrmStageValue): Promise<void>;
  verify(): Promise<{ ok: boolean; detail: string }>;
}

/** In-memory stand-in that proves the wiring. Set `failNext` in tests to see retries. */
export class MockCrmConnector implements CrmConnector {
  readonly kind = 'mock';
  static readonly records = new Map<string, PushLead>();
  static failNext = 0;

  async pushLead(lead: PushLead): Promise<{ externalId: string }> {
    if (MockCrmConnector.failNext > 0) {
      MockCrmConnector.failNext--;
      throw new Error('Mock CRM is unavailable');
    }
    const externalId = `mock-${randomUUID()}`;
    MockCrmConnector.records.set(externalId, lead);
    return { externalId };
  }

  async updateStage(externalId: string, stage: CrmStageValue): Promise<void> {
    const r = MockCrmConnector.records.get(externalId);
    if (r) r.stage = stage;
  }

  async verify(): Promise<{ ok: boolean; detail: string }> {
    return { ok: true, detail: 'Mock connector: leads are kept in memory only' };
  }
}

export function createConnector(kind: string): CrmConnector | null {
  if (kind === 'mock') return new MockCrmConnector();
  return null;
}
