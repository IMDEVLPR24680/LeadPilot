import { DEFAULT_WEIGHTS, type CroOutput, type CroResponse } from '@leadpilot/shared';
import { AgentUnavailable, InvalidAgentAnswer, type AgentClient, type AgentRequest } from './agent-client';
import { think } from './brain';

const KB = '[Approved price range] Retainer: PKR 150,000–400,000 per month.';

function out(over: Partial<CroOutput> = {}, q: Partial<CroOutput['qualification']> = {}): CroOutput {
  return {
    reply_text: 'Thanks! What would you like to improve first?',
    qualification: {
      score: 40,
      interest_level: 'medium',
      industry_fit: 'good',
      intent: 'curious',
      need: 'vague',
      budget_signal: 'unknown',
      timeline_signal: 'unknown',
      decision_maker: 'unknown',
      explicit_interest: false,
      rationale: 'Interested but vague.',
      ...q,
    },
    action: 'continue',
    handover_summary: '',
    ...over,
  };
}

/** A stand-in for the agents service that answers from a script. */
function scripted(...answers: (CroOutput | Error)[]) {
  const calls: AgentRequest[] = [];
  const client = {
    async respond(req: AgentRequest): Promise<CroResponse> {
      calls.push(req);
      const a = answers.shift();
      if (!a) throw new Error('no more answers');
      if (a instanceof Error) throw a;
      return { output: a, model: 'mock', input_tokens: 100, output_tokens: 50, cost_usd: 0.01 };
    },
  } as unknown as AgentClient;
  return { client, calls };
}

const req = { history: [{ direction: 'inbound', body: 'hi', ai_generated: false }] } as unknown as AgentRequest;
const run = (client: AgentClient, channel: 'email' | 'whatsapp' = 'whatsapp') => think(client, req, channel, KB, DEFAULT_WEIGHTS, 70);

describe('one agent turn', () => {
  it('scores in code from the signals, not from the model’s own number', async () => {
    const { client } = scripted(out());
    const t = await run(client);
    // 30×0.6 + 20×1 + 20×0.5 = 48 (the model said 40)
    expect(t.score).toBe(48);
    expect(t.response.output.qualification.score).toBe(40);
    expect(t.action).toBe('continue');
    expect(t.reply).toMatch(/improve/);
  });

  it('retries once with a hint when the answer doesn’t fit the schema', async () => {
    const { client, calls } = scripted(new InvalidAgentAnswer('bad'), out());
    const t = await run(client);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.retry_hint).toMatch(/schema/);
    expect(t.action).toBe('continue');
  });

  it('gives up (for the worker to retry or escalate) after a second bad answer or an outage', async () => {
    await expect(run(scripted(new InvalidAgentAnswer('bad'), new InvalidAgentAnswer('bad')).client)).rejects.toBeInstanceOf(InvalidAgentAnswer);
    await expect(run(scripted(new AgentUnavailable('down')).client)).rejects.toBeInstanceOf(AgentUnavailable);
  });

  it('asks again once when a WhatsApp reply is too long, and counts both costs', async () => {
    const { client, calls } = scripted(out({ reply_text: 'One. Two. Three. Four.' }), out({ reply_text: 'Short now.' }));
    const t = await run(client);
    expect(calls[1]!.retry_hint).toMatch(/too long/);
    expect(t.reply).toBe('Short now.');
    expect(t.costUsd).toBeCloseTo(0.02);
  });

  it('escalates instead of sending an invented price', async () => {
    const { client } = scripted(out({ reply_text: 'It is PKR 99,000 per month.' }));
    const t = await run(client);
    expect(t.action).toBe('escalate');
    expect(t.reply).toBeNull();
    expect(t.guardrail).toMatch(/price/);
  });

  it('still opts out when the confirmation itself fails a check', async () => {
    const { client } = scripted(out({ reply_text: 'Removed! Here is 50% off if you change your mind.', action: 'opt_out' }));
    const t = await run(client);
    expect(t.action).toBe('opt_out');
    expect(t.reply).toBeNull();
  });

  it('hands over only with a high enough score and explicit interest', async () => {
    const hot = { interest_level: 'high', need: 'clear', timeline_signal: 'now', decision_maker: 'yes' } as const;
    // 30 + 20 + 20 + 10 + 0 + 10 = 90, but no explicit request: keep talking.
    const a = await run(scripted(out({ action: 'handover' }, hot)).client);
    expect(a.action).toBe('continue');
    expect(a.guardrail).toMatch(/explicit interest/);
    const b = await run(scripted(out({ action: 'continue', handover_summary: 'Wants a quote.' }, { ...hot, explicit_interest: true })).client);
    expect(b.action).toBe('handover');
    expect(b.score).toBe(90);
  });
});
