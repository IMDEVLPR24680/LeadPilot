import type { ConsentModeValue, OptInStatusValue, SendChannel } from '@leadpilot/shared';

export interface ConsentRuleRow {
  country: string;
  channel: string;
  mode: ConsentModeValue;
}

/** The rule for this country and channel, else the channel's "*" rule, else consent required. */
export function consentMode(rules: readonly ConsentRuleRow[], country: string | null | undefined, channel: SendChannel): ConsentModeValue {
  const c = country?.toUpperCase();
  return (
    rules.find((r) => r.channel === channel && c && r.country === c)?.mode ??
    rules.find((r) => r.channel === channel && r.country === '*')?.mode ??
    'consent_required'
  );
}

export type SkipReason = 'suppressed' | 'no_consent' | 'no_address';

/**
 * Whether a contact may be messaged on a channel. WhatsApp always needs a
 * WhatsApp opt-in (Meta policy), whatever the country rule says.
 */
export function consentBlocks(input: {
  channel: SendChannel;
  mode: ConsentModeValue;
  optInStatus: OptInStatusValue;
  waOptInStatus: OptInStatusValue;
}): string | null {
  const status = input.channel === 'whatsapp' ? input.waOptInStatus : input.optInStatus;
  if (status === 'opted_out') return 'Opted out';
  if (input.mode === 'blocked') return 'Country rule: never send';
  if (input.channel === 'whatsapp' && status !== 'opted_in') return 'No WhatsApp opt-in';
  if (input.mode === 'consent_required' && status !== 'opted_in') return 'Country rule: consent required';
  return null;
}
