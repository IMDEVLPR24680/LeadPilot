import type { CroAction, SendChannel } from '@leadpilot/shared';

/**
 * Checks on the CRO agent, in code (the prompt asks; these make sure). Pure functions,
 * unit-tested in guardrails.spec.ts.
 */

const BOUNDARY = '[\\p{L}\\p{N}]';

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The first escalation word or phrase found as a whole word, case-insensitively. */
export function findEscalationWord(text: string, words: readonly string[]): string | null {
  for (const w of words) {
    const word = w.trim();
    if (!word) continue;
    if (new RegExp(`(?<!${BOUNDARY})${escape(word)}(?!${BOUNDARY})`, 'iu').test(text)) return word;
  }
  return null;
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"']+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|pk|ae|uk|info|biz|app|dev|me|ai|example|test)(?:\/[^\s<>()"']*)?/giu;
const MONEY_RE = /(?:[$€£₨]|\b(?:rs|pkr|usd|aed|gbp|eur|sar)\.?)\s?\d[\d,.]*|\d[\d,.]*\s?(?:%|percent\b|(?:k|m)?\s?(?:rs|pkr|usd|aed|gbp|eur|sar|dollars?|rupees?|dirhams?)\b|\/(?:month|mo|year|yr|hour|hr)\b)/giu;
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DATE_RE = new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTHS})\\b|\\b(?:${MONTHS})\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{2,4})?\\b`, 'giu');
const PROMISE_WORDS = ['discount', 'guarantee', 'guaranteed', 'free of charge', 'limited time', 'offer ends', 'deadline', 'promo code', 'special offer', '% off'];
const HUMAN_CLAIMS = [
  /\b(?:i am|i'm|im)\s+(?:a\s+)?(?:real\s+)?(?:human|person|human being)\b/iu,
  /\b(?:i am|i'm|im)\s+not\s+(?:an?\s+)?(?:ai|bot|robot|machine|computer)\b/iu,
  /\bnot\s+(?:an?\s+)?(?:ai|bot|robot)\b(?!\s+(?:yet|only))/iu,
  /\bmain\s+insaan\s+(?:hoon|hun)\b/iu,
  /میں\s+انسان\s+ہوں/u,
];

function host(u: string): string {
  return u
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/[.,;:!?)\]]+$/, '')
    .toLowerCase();
}

function numbersIn(s: string): string[] {
  return (s.match(/\d[\d,.]*\d|\d/g) ?? []).map((n) => n.replace(/[,]/g, '').replace(/\.$/, ''));
}

export interface ReplyCheck {
  /** Why the reply can't be sent, or null. */
  problem: string | null;
  /** Worth one more try with a hint (too long); otherwise escalate straight away. */
  retryable: boolean;
}

/**
 * Links, prices, percentages, dates and promises must come from the approved knowledge
 * base; the agent must not claim to be human; replies must fit the channel.
 */
export function checkReply(reply: string, channel: SendChannel, knowledgeText: string): ReplyCheck {
  const kb = knowledgeText.toLowerCase();
  const kbHosts = (knowledgeText.match(URL_RE) ?? []).map(host);

  for (const u of reply.match(URL_RE) ?? []) {
    const h = host(u);
    if (!kbHosts.some((k) => k === h || k.startsWith(h) || h.startsWith(k))) return { problem: `link not in the knowledge base (${h})`, retryable: false };
  }
  const kbNumbers = new Set(numbersIn(knowledgeText));
  for (const m of reply.match(MONEY_RE) ?? []) {
    if (numbersIn(m).some((n) => !kbNumbers.has(n))) return { problem: `price or figure not in the knowledge base (${m.trim()})`, retryable: false };
  }
  for (const m of reply.match(DATE_RE) ?? []) {
    if (!kb.includes(m.toLowerCase())) return { problem: `date not in the knowledge base (${m.trim()})`, retryable: false };
  }
  const lower = reply.toLowerCase();
  for (const w of PROMISE_WORDS) {
    if (lower.includes(w) && !kb.includes(w)) return { problem: `promise not in the knowledge base (“${w}”)`, retryable: false };
  }
  if (HUMAN_CLAIMS.some((re) => re.test(reply))) return { problem: 'claimed to be human', retryable: false };

  if (channel === 'whatsapp') {
    const sentences = reply
      .split(/(?<=[.!?۔؟])\s+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    if (sentences.length > 3) return { problem: `too long for WhatsApp (${sentences.length} sentences, max 3)`, retryable: true };
  } else {
    const words = reply.split(/\s+/).filter(Boolean).length;
    if (words > 120) return { problem: `too long for email (${words} words, max 120)`, retryable: true };
  }
  return { problem: null, retryable: false };
}

/** Code has the last word on handover: score ≥ threshold AND explicit interest. */
export function decideAction(model: CroAction, score: number, explicitInterest: boolean, threshold: number): { action: CroAction; changed: string | null } {
  const qualifies = score >= threshold && explicitInterest;
  if (model === 'handover' && !qualifies) {
    return { action: 'continue', changed: `handover needs a score of ${threshold}+ and explicit interest (score ${score}${explicitInterest ? '' : ', no explicit interest'})` };
  }
  if (model === 'continue' && qualifies) return { action: 'handover', changed: `score ${score} with explicit interest: handed over` };
  return { action: model, changed: null };
}

const AI_MENTION = /\bAI\b|artificial intelligence|اے\s?آئی|مصنوعی ذہانت/u;

/** First AI message in a conversation must say it's an AI (EU AI Act Art. 50; decision 1.3). */
export function withDisclosure(reply: string, agentName: string, companyName: string): string {
  if (AI_MENTION.test(reply)) return reply;
  return `I'm ${agentName}, an AI assistant for ${companyName}. ${reply}`;
}

/** Every AI email is signed as an AI assistant. */
export function emailSignature(reply: string, agentName: string, companyName: string): string {
  return `${reply.trimEnd()}\n\n${agentName}\nAI assistant, ${companyName}`;
}
