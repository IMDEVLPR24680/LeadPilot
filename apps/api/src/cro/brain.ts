import { playbookScore, scoreBreakdown, signalsOf, type CroAction, type CroResponse, type PlaybookWeights, type ScoreBreakdown, type SendChannel } from '@leadpilot/shared';
import { AgentClient, InvalidAgentAnswer, type AgentRequest } from './agent-client';
import { checkReply, decideAction } from './guardrails';

export interface Thought {
  response: CroResponse;
  /** What will happen: the model's action after the code's checks. */
  action: CroAction;
  /** The reply that may be sent (null: nothing to send). */
  reply: string | null;
  score: number;
  breakdown: ScoreBreakdown;
  /** What a guardrail changed, if anything. */
  guardrail: string | null;
  costUsd: number;
}

/**
 * One agent turn with every check after the model: schema (with one retry), the playbook
 * score in code, the reply checks (one retry for length), and the handover rule.
 * Shared by the worker and the console's test conversation.
 */
export async function think(client: AgentClient, req: AgentRequest, channel: SendChannel, knowledgeText: string, weights: PlaybookWeights, threshold: number): Promise<Thought> {
  let cost = 0;
  let response: CroResponse;
  try {
    response = await client.respond(req);
  } catch (err) {
    if (!(err instanceof InvalidAgentAnswer)) throw err;
    response = await client.respond({ ...req, retry_hint: 'your JSON did not match the required schema' });
  }
  cost += response.cost_usd;

  let reply = response.output.reply_text.trim() || null;
  let check = reply ? checkReply(reply, channel, knowledgeText) : { problem: null, retryable: false };
  if (check.problem && check.retryable) {
    const again = await client.respond({ ...req, retry_hint: check.problem });
    cost += again.cost_usd;
    response = { ...again, cost_usd: cost };
    reply = response.output.reply_text.trim() || null;
    check = reply ? checkReply(reply, channel, knowledgeText) : { problem: null, retryable: false };
  }

  const q = response.output.qualification;
  const signals = signalsOf(q);
  const score = playbookScore(signals, weights);
  const breakdown = scoreBreakdown(signals, weights);

  if (check.problem) {
    // An opt-out still goes through (with our own confirmation); anything else waits for a person.
    const action: CroAction = response.output.action === 'opt_out' ? 'opt_out' : 'escalate';
    return { response, action, reply: null, score, breakdown, guardrail: `Reply held back: ${check.problem}`, costUsd: cost };
  }
  const decided = decideAction(response.output.action, score, q.explicit_interest, threshold);
  return { response, action: decided.action, reply, score, breakdown, guardrail: decided.changed, costUsd: cost };
}
