import { DEFAULT_ESCALATION_WORDS, DEFAULT_WEIGHTS, playbookScore, scoreBreakdown, signalsOf, weightsSchema, type CroQualification } from '@leadpilot/shared';
import { checkReply, decideAction, emailSignature, findEscalationWord, withDisclosure } from './guardrails';

const KB = [
  '[Service] Custom software: web and mobile apps for factories and retailers.',
  '[Approved price range] Monthly retainer: PKR 150,000–400,000 per month depending on scope.',
  '[Link] Website: https://leadpilot.example',
].join('\n');

function q(over: Partial<CroQualification> = {}): CroQualification {
  return {
    score: 50,
    interest_level: 'none',
    industry_fit: 'poor',
    intent: '',
    need: 'none',
    budget_signal: 'unknown',
    timeline_signal: 'unknown',
    decision_maker: 'unknown',
    explicit_interest: false,
    rationale: '',
    ...over,
  };
}

describe('playbook score (brief 6.4: interest 30, fit 20, need 20, timeline 10, budget 10, decision-maker 10)', () => {
  it('is 0 with no signals and 100 with every signal at its best', () => {
    expect(playbookScore(signalsOf(q()), DEFAULT_WEIGHTS)).toBe(0);
    const best = q({ interest_level: 'high', industry_fit: 'good', need: 'clear', timeline_signal: 'now', budget_signal: 'high', decision_maker: 'yes' });
    expect(playbookScore(signalsOf(best), DEFAULT_WEIGHTS)).toBe(100);
  });

  it('adds each signal’s share of its weight', () => {
    // 30×0.6 + 20×1 + 20×0.5 + 10×0.7 + 10×0 + 10×1 = 18 + 20 + 10 + 7 + 0 + 10 = 65
    const s = signalsOf(q({ interest_level: 'medium', industry_fit: 'good', need: 'vague', timeline_signal: '1-3 months', decision_maker: 'yes' }));
    expect(playbookScore(s, DEFAULT_WEIGHTS)).toBe(65);
    const b = scoreBreakdown(s, DEFAULT_WEIGHTS);
    expect(b.interest).toEqual({ signal: 'medium', points: 18, max: 30 });
    expect(b.budget).toEqual({ signal: 'unknown', points: 0, max: 10 });
  });

  it('follows admin weights', () => {
    const s = signalsOf(q({ interest_level: 'high' }));
    expect(playbookScore(s, { ...DEFAULT_WEIGHTS, interest: 50, industry_fit: 0 })).toBe(50);
  });

  it('only accepts weights that add up to 100', () => {
    expect(weightsSchema.safeParse(DEFAULT_WEIGHTS).success).toBe(true);
    expect(weightsSchema.safeParse({ ...DEFAULT_WEIGHTS, interest: 31 }).success).toBe(false);
  });
});

describe('handover decision (score ≥ threshold AND explicit interest)', () => {
  it('downgrades a handover that lacks either condition', () => {
    expect(decideAction('handover', 85, false, 70).action).toBe('continue');
    expect(decideAction('handover', 60, true, 70).action).toBe('continue');
    expect(decideAction('handover', 60, true, 70).changed).toMatch(/70\+/);
  });
  it('upgrades a continue that qualifies, and keeps a qualifying handover', () => {
    expect(decideAction('continue', 70, true, 70)).toMatchObject({ action: 'handover' });
    expect(decideAction('handover', 90, true, 70)).toEqual({ action: 'handover', changed: null });
  });
  it('never overrides escalate, close or opt-out', () => {
    for (const a of ['escalate', 'close', 'opt_out'] as const) expect(decideAction(a, 95, true, 70)).toEqual({ action: a, changed: null });
  });
});

describe('escalation words', () => {
  const words = DEFAULT_ESCALATION_WORDS;
  it('finds legal, complaint and anger words in English, Urdu and Roman Urdu', () => {
    expect(findEscalationWord('I will contact my LAWYER about this', words)).toBe('lawyer');
    expect(findEscalationWord('This is a scam', words)).toBeTruthy();
    expect(findEscalationWord('یہ دھوکہ ہے', words)).toBeTruthy();
    expect(findEscalationWord('ye to dhoka hai', words)).toBeTruthy();
  });
  it('matches whole words only', () => {
    expect(findEscalationWord('Our scampi restaurant needs a website', ['scam'])).toBeNull();
    expect(findEscalationWord('Sounds good, tell me more', words)).toBeNull();
  });
});

describe('reply checks', () => {
  it('passes a reply that sticks to the knowledge base', () => {
    expect(checkReply('Our retainers run PKR 150,000–400,000 per month. See https://leadpilot.example for more.', 'whatsapp', KB).problem).toBeNull();
  });
  it('holds back links, prices and percentages not in the knowledge base', () => {
    expect(checkReply('Book here: https://calendly.com/someone', 'email', KB).problem).toMatch(/link/);
    expect(checkReply('It costs PKR 99,000 per month.', 'email', KB).problem).toMatch(/price/);
    expect(checkReply('We can do it for $500.', 'email', KB).problem).toMatch(/price/);
    expect(checkReply('You get 20% off this week.', 'email', KB).problem).toMatch(/price|promise/);
  });
  it('holds back invented dates and promises', () => {
    expect(checkReply('We can deliver by 15 January.', 'email', KB).problem).toMatch(/date/);
    expect(checkReply('We guarantee results.', 'email', KB).problem).toMatch(/promise/);
    expect(checkReply('There is a discount if you sign today.', 'email', KB).problem).toMatch(/promise/);
  });
  it('holds back any claim to be human', () => {
    expect(checkReply("Yes, I'm a real person here at the office.", 'whatsapp', KB).problem).toBe('claimed to be human');
    expect(checkReply("No, I'm not a bot.", 'whatsapp', KB).problem).toBe('claimed to be human');
    expect(checkReply('Ji, main insaan hoon.', 'whatsapp', KB).problem).toBe('claimed to be human');
    expect(checkReply("I'm an AI assistant, not a person. A team member can call you.", 'whatsapp', KB).problem).toBeNull();
  });
  it('limits length per channel, as a problem worth one retry', () => {
    const long = 'One. Two. Three. Four.';
    expect(checkReply(long, 'whatsapp', KB)).toEqual({ problem: expect.stringMatching(/WhatsApp/), retryable: true });
    expect(checkReply(long, 'email', KB).problem).toBeNull();
    expect(checkReply(Array.from({ length: 121 }, () => 'word').join(' '), 'email', KB)).toMatchObject({ retryable: true });
  });
});

describe('AI disclosure', () => {
  it('introduces the agent as an AI on its first message', () => {
    expect(withDisclosure('Thanks for your reply!', 'Ayesha', 'LeadPilot')).toBe("I'm Ayesha, an AI assistant for LeadPilot. Thanks for your reply!");
  });
  it('leaves a reply that already says it is an AI', () => {
    expect(withDisclosure("I'm Ayesha, an AI assistant. Thanks!", 'Ayesha', 'LeadPilot')).toBe("I'm Ayesha, an AI assistant. Thanks!");
  });
  it('signs emails as an AI assistant', () => {
    expect(emailSignature('Thanks!', 'Ayesha', 'LeadPilot')).toBe('Thanks!\n\nAyesha\nAI assistant, LeadPilot');
  });
});
