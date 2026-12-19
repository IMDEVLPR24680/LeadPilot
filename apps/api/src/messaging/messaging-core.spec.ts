import { createSign, generateKeyPairSync } from 'node:crypto';
import { DEFAULT_CONSENT_RULES, DEFAULT_OPT_OUT_KEYWORDS, isOptOutMessage } from '@leadpilot/shared';
import { consentBlocks, consentMode } from './consent';
import { stripQuotedReply } from './providers/email.provider';
import { SnsVerifier, isAmazonSnsUrl, snsStringToSign, type SnsMessage } from './providers/sns-verifier';
import { metaSignature, parseMetaWebhook, verifyMetaSignature } from './providers/whatsapp.provider';
import { hasPlaceholders, renderSubject, renderText, templateVariables, textToHtml, toMetaBody, unknownVariables } from './render';
import { clickUrl, isTrackingToken, newTrackingToken, tokenFromReplyAddress, verifyClick } from './tracking';

describe('template rendering', () => {
  const body = 'Hi {{first_name_or_team}},\n\n{{one_line_personalisation}}\n\nWe help {{industry}} firms in {{city}}.\n\n{{sender_name}}';

  it('lists variables in order and flags unknown ones', () => {
    expect(templateVariables(body)).toEqual(['first_name_or_team', 'one_line_personalisation', 'industry', 'city', 'sender_name']);
    expect(unknownVariables(body, 'Hello {{price}} {{ company_name }}')).toEqual(['price']);
  });

  it('fills variables and drops a line left empty (no personalisation)', () => {
    const out = renderText(body, { first_name_or_team: 'team', industry: 'Textile', city: 'Karachi', sender_name: 'Sara' });
    expect(out).toBe('Hi team,\n\nWe help Textile firms in Karachi.\n\nSara');
  });

  it('keeps the personalisation line when present', () => {
    expect(renderText(body, { one_line_personalisation: 'Loved your denim range.' })).toContain('\n\nLoved your denim range.\n\n');
  });

  it('renders subjects on one line', () => {
    expect(renderSubject('{{industry}}-specific idea for  {{company_name}}', { industry: 'IT', company_name: 'Byteforge' })).toBe('IT-specific idea for Byteforge');
  });

  it('escapes HTML and wraps links', () => {
    const html = textToHtml('A <b>&</b> B\nsee https://x.example/a?b=1\n\nnext', (u) => `T(${u})`);
    expect(html).toBe('<p>A &lt;b&gt;&amp;&lt;/b&gt; B<br>see <a href="T(https://x.example/a?b=1)">https://x.example/a?b=1</a></p>\n<p>next</p>');
  });

  it('converts to Meta positional parameters', () => {
    expect(toMetaBody('Hi {{first_name_or_team}}, {{company_name}} and {{first_name_or_team}}')).toEqual({
      text: 'Hi {{1}}, {{2}} and {{1}}',
      order: ['first_name_or_team', 'company_name'],
    });
  });

  it('detects unedited placeholders', () => {
    expect(hasPlaceholders('We help with [edit: what you offer]')).toBe(true);
    expect(hasPlaceholders('We help with cloud migrations')).toBe(false);
  });
});

describe('tracking links', () => {
  it('makes url-safe tokens', () => {
    const t = newTrackingToken();
    expect(isTrackingToken(t)).toBe(true);
    expect(isTrackingToken('../etc/passwd')).toBe(false);
  });

  it('signs click redirects and refuses tampering and non-http targets', () => {
    const t = newTrackingToken();
    const u = new URL(clickUrl(t, 'https://example.com/a?b=1'));
    expect(verifyClick(t, u.searchParams.get('u')!, u.searchParams.get('s')!)).toBe('https://example.com/a?b=1');
    expect(verifyClick(t, 'https://evil.example/', u.searchParams.get('s')!)).toBeNull();
    expect(verifyClick(newTrackingToken(), u.searchParams.get('u')!, u.searchParams.get('s')!)).toBeNull();
    const js = new URL(clickUrl(t, 'javascript:alert(1)'));
    expect(verifyClick(t, js.searchParams.get('u')!, js.searchParams.get('s')!)).toBeNull();
  });

  it('reads the token from a reply-to address', () => {
    const t = newTrackingToken();
    expect(tokenFromReplyAddress(`Someone <reply+${t}@reply.example.com>`)).toBe(t);
    expect(tokenFromReplyAddress('hello@example.com')).toBeNull();
  });
});

describe('consent', () => {
  const rules = DEFAULT_CONSENT_RULES;
  const base = { optInStatus: 'unknown', waOptInStatus: 'unknown' } as const;

  it('uses the country rule, then "*", then consent required', () => {
    expect(consentMode(rules, 'PK', 'email')).toBe('opt_out_ok');
    expect(consentMode(rules, 'FR', 'email')).toBe('consent_required');
    expect(consentMode([], 'PK', 'email')).toBe('consent_required');
  });

  it('allows cold email where the rule says opt-out is enough', () => {
    expect(consentBlocks({ ...base, channel: 'email', mode: 'opt_out_ok' })).toBeNull();
    expect(consentBlocks({ ...base, channel: 'email', mode: 'consent_required' })).toMatch(/consent required/);
    expect(consentBlocks({ ...base, optInStatus: 'opted_in', channel: 'email', mode: 'consent_required' })).toBeNull();
    expect(consentBlocks({ ...base, optInStatus: 'opted_in', channel: 'email', mode: 'blocked' })).toMatch(/never/);
  });

  it('always needs a WhatsApp opt-in, even where cold email is fine', () => {
    expect(consentBlocks({ ...base, channel: 'whatsapp', mode: 'opt_out_ok' })).toBe('No WhatsApp opt-in');
    expect(consentBlocks({ ...base, waOptInStatus: 'opted_in', channel: 'whatsapp', mode: 'opt_out_ok' })).toBeNull();
    expect(consentBlocks({ ...base, waOptInStatus: 'opted_out', channel: 'whatsapp', mode: 'opt_out_ok' })).toBe('Opted out');
  });
});

describe('opt-out keywords (English, Urdu, Roman Urdu)', () => {
  const kw = DEFAULT_OPT_OUT_KEYWORDS.map((k) => k.keyword);
  it.each(['STOP', 'stop.', 'Stop please', 'please STOP!', 'Unsubscribe me', 'opt-out', 'بند کریں', 'بند کریں۔', 'ان سبسکرائب', 'Band karo', 'band karo plz', 'mat bhejo'])(
    'treats %p as an opt-out',
    (text) => expect(isOptOutMessage(text, kw)).toBe(true),
  );
  it.each(['stop by our booth', 'When do you stop production?', 'Interested, please send details', 'band baja', ''])('does not treat %p as an opt-out', (text) =>
    expect(isOptOutMessage(text, kw)).toBe(false),
  );
});

describe('email replies', () => {
  it('keeps only the new text', () => {
    expect(stripQuotedReply('Yes, call me Tuesday.\n\nOn Mon, 1 Jan 2027, Sara <s@x.com> wrote:\n> Hi team')).toBe('Yes, call me Tuesday.');
    expect(stripQuotedReply('Sounds good\r\n> quoted')).toBe('Sounds good');
  });
});

describe('Meta webhooks', () => {
  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA',
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: 'PN1' },
              contacts: [{ profile: { name: 'Ali' }, wa_id: '923001234567' }],
              messages: [{ id: 'wamid.IN1', from: '923001234567', timestamp: '1766140000', type: 'text', text: { body: 'Hello' } }],
              statuses: [{ id: 'wamid.OUT1', status: 'failed', timestamp: '1766140001', errors: [{ code: 131026, title: 'Message undeliverable' }] }],
            },
          },
          { field: 'phone_number_quality_update', value: { display_phone_number: '15550100001', event: 'FLAGGED', current_limit: 'TIER_250' } },
        ],
      },
    ],
  };

  it('verifies the X-Hub-Signature-256 header', () => {
    const raw = Buffer.from(JSON.stringify(payload));
    expect(verifyMetaSignature(raw, metaSignature(raw, 'app-secret'), 'app-secret')).toBe(true);
    expect(verifyMetaSignature(raw, metaSignature(raw, 'other'), 'app-secret')).toBe(false);
    expect(verifyMetaSignature(raw, undefined, 'app-secret')).toBe(false);
  });

  it('parses messages, statuses and quality updates', () => {
    const events = parseMetaWebhook(payload);
    expect(events).toEqual([
      expect.objectContaining({ kind: 'message', eventId: 'in:wamid.IN1', from: '+923001234567', profileName: 'Ali', text: 'Hello', phoneNumberId: 'PN1' }),
      expect.objectContaining({ kind: 'status', eventId: 'wamid.OUT1:failed', status: 'failed', errorCode: 131026 }),
      expect.objectContaining({ kind: 'quality', displayNumber: '+15550100001', event: 'FLAGGED' }),
    ]);
  });
});

describe('SNS signatures', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const certUrl = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem';
  const sign = (m: Omit<SnsMessage, 'Signature'>): SnsMessage => {
    const s = createSign('RSA-SHA256');
    s.update(snsStringToSign(m as SnsMessage));
    return { ...m, Signature: s.sign(privateKey, 'base64') } as SnsMessage;
  };
  const message = () =>
    sign({
      Type: 'Notification',
      MessageId: 'm1',
      TopicArn: 'arn:aws:sns:us-east-1:123:ses-events',
      Message: '{"eventType":"Delivery"}',
      Timestamp: new Date().toISOString(),
      SignatureVersion: '2',
      SigningCertURL: certUrl,
    });
  const verifier = new SnsVerifier(async () => publicKey.export({ type: 'spki', format: 'pem' }).toString());

  it('accepts a correctly signed message', async () => {
    await expect(verifier.verify(message())).resolves.toMatchObject({ MessageId: 'm1' });
  });

  it('rejects tampering, foreign certificate hosts and stale messages', async () => {
    await expect(verifier.verify({ ...message(), Message: '{"eventType":"Bounce"}' })).resolves.toBeNull();
    await expect(verifier.verify({ ...message(), SigningCertURL: 'https://evil.example/cert.pem' })).resolves.toBeNull();
    const old = sign({ ...message(), Timestamp: new Date(Date.now() - 2 * 3600_000).toISOString() });
    await expect(verifier.verify(old)).resolves.toBeNull();
  });

  it('only trusts Amazon SNS hosts', () => {
    expect(isAmazonSnsUrl('https://sns.eu-west-1.amazonaws.com/x.pem', '.pem')).toBe(true);
    expect(isAmazonSnsUrl('http://sns.eu-west-1.amazonaws.com/x.pem', '.pem')).toBe(false);
    expect(isAmazonSnsUrl('https://sns.eu-west-1.amazonaws.com.evil.example/x.pem', '.pem')).toBe(false);
  });
});
