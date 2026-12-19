import { Injectable } from '@nestjs/common';
import { croOutputSchema, type CroResponse, type PlaybookWeights } from '@leadpilot/shared';
import { getEnv } from '../config/env';

export interface AgentRequest {
  agent_name: string;
  company_name: string;
  service_summary: string;
  contact_name: string | null;
  lead_company: string;
  industry: string | null;
  city: string | null;
  country: string | null;
  channel: 'email' | 'whatsapp';
  campaign_name: string | null;
  campaign_message: string | null;
  knowledge: { type: string; title: string; body: string }[];
  weights: PlaybookWeights;
  handover_threshold: number;
  disclose_ai: boolean;
  history: { direction: 'inbound' | 'outbound'; body: string; ai_generated: boolean }[];
  retry_hint?: string | null;
}

/** The answer didn't validate (agents service said 422, or our own check failed). */
export class InvalidAgentAnswer extends Error {}
/** The agents service is down or failed: worth retrying later. */
export class AgentUnavailable extends Error {}

@Injectable()
export class AgentClient {
  async respond(req: AgentRequest): Promise<CroResponse> {
    const env = getEnv();
    let res: Response;
    try {
      res = await fetch(`${env.AGENTS_URL}/cro/respond`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-service-token': env.INTERNAL_SERVICE_TOKEN },
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(150_000),
      });
    } catch (err) {
      throw new AgentUnavailable(`agents service unreachable: ${(err as Error).message}`);
    }
    if (res.status === 422) throw new InvalidAgentAnswer('the answer didn’t match the schema');
    if (!res.ok) throw new AgentUnavailable(`agents service answered ${res.status}`);
    const body = (await res.json()) as CroResponse;
    // Validated in the agents service and again here: the API trusts nothing it didn't check.
    const parsed = croOutputSchema.safeParse(body.output);
    if (!parsed.success) throw new InvalidAgentAnswer('the answer didn’t match the schema');
    return { ...body, output: parsed.data };
  }

  async health(): Promise<{ llm_provider: string } | null> {
    try {
      const res = await fetch(`${getEnv().AGENTS_URL}/health`, { signal: AbortSignal.timeout(3000) });
      return res.ok ? ((await res.json()) as { llm_provider: string }) : null;
    } catch {
      return null;
    }
  }
}
