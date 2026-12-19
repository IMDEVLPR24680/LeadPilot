import { TEMPLATE_PLACEHOLDER_MARK, TEMPLATE_VARIABLES, type TemplateVariable } from '@leadpilot/shared';

const VAR_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;
const KNOWN = new Set<string>(TEMPLATE_VARIABLES);

/** Variable names in order of first use. */
export function templateVariables(text: string): string[] {
  const seen: string[] = [];
  for (const m of text.matchAll(VAR_RE)) if (!seen.includes(m[1]!)) seen.push(m[1]!);
  return seen;
}

export function unknownVariables(...texts: (string | null | undefined)[]): string[] {
  return [...new Set(texts.flatMap((t) => (t ? templateVariables(t) : [])).filter((v) => !KNOWN.has(v)))];
}

export function hasPlaceholders(...texts: (string | null | undefined)[]): boolean {
  return texts.some((t) => t?.toLowerCase().includes(TEMPLATE_PLACEHOLDER_MARK));
}

export type TemplateVars = Partial<Record<TemplateVariable, string | null | undefined>>;

/**
 * Fills `{{variables}}`. A missing value renders as nothing; a line left empty by
 * that (an unused personalisation line) is dropped, and runs of blank lines collapse.
 */
export function renderText(text: string, vars: TemplateVars): string {
  const lines = text.split(/\r?\n/).map((line) => {
    const hadVar = VAR_RE.test(line);
    VAR_RE.lastIndex = 0;
    const out = line.replace(VAR_RE, (_, name: string) => (vars[name as TemplateVariable] ?? '').toString());
    return hadVar && !out.trim() ? null : out.replace(/[ \t]+$/, '');
  });
  return lines
    .filter((l): l is string => l !== null)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Subject lines: single line, no doubled spaces. */
export function renderSubject(subject: string, vars: TemplateVars): string {
  return renderText(subject, vars).replace(/\s+/g, ' ').trim();
}

const URL_RE = /\bhttps?:\/\/[^\s<>"')]+/g;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Rewrites every URL in plain text (used for click tracking in the text part). */
export function rewriteLinks(text: string, wrap: (url: string) => string): string {
  return text.replace(URL_RE, (url) => wrap(url));
}

/** Plain text → simple HTML: escaped, paragraphs, line breaks, links (wrapped for tracking). */
export function textToHtml(text: string, wrap: (url: string) => string = (u) => u): string {
  const paragraphs = text.split(/\n{2,}/).map((p) => {
    const parts: string[] = [];
    let last = 0;
    for (const m of p.matchAll(URL_RE)) {
      parts.push(escapeHtml(p.slice(last, m.index)));
      parts.push(`<a href="${escapeHtml(wrap(m[0]))}">${escapeHtml(m[0])}</a>`);
      last = m.index! + m[0].length;
    }
    parts.push(escapeHtml(p.slice(last)));
    return `<p>${parts.join('').replace(/\n/g, '<br>')}</p>`;
  });
  return paragraphs.join('\n');
}

/** Template body → Meta's positional `{{1}}` form, with the variable order for parameters. */
export function toMetaBody(body: string): { text: string; order: string[] } {
  const order = templateVariables(body);
  const text = body.replace(VAR_RE, (_, name: string) => `{{${order.indexOf(name) + 1}}}`);
  return { text, order };
}

/** Example values Meta asks for when a template is submitted. */
export const EXAMPLE_VARS: Record<TemplateVariable, string> = {
  company_name: 'Alpha Textiles',
  industry: 'Textile',
  city: 'Karachi',
  country: 'PK',
  first_name_or_team: 'team',
  sender_name: 'Sara',
  sender_company: 'LeadPilot',
  one_line_personalisation: 'I noticed your denim range while looking at Karachi textile mills.',
  whatsapp_link: 'https://wa.me/15550100001',
};
