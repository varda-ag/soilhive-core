import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { EMAIL_EVENTS, sampleValues } from '../../../src/jobs/notification-email/emailEvents';
import { DEFAULT_EMAIL_TEMPLATES, fillTemplate, findUnknownPlaceholders } from '../../../src/jobs/notification-email/emailTemplates';
import { EmailEvent } from '../../../src/types/enums';

const BASE_URL = 'https://soilhive.example';

describe('DEFAULT_EMAIL_TEMPLATES', () => {
  it.each(Object.values(EmailEvent))('has one for %s that uses every placeholder of its event, and no other', event => {
    const template = DEFAULT_EMAIL_TEMPLATES[event];
    const filled = fillTemplate(template, sampleValues(event, BASE_URL));

    for (const name of Object.keys(EMAIL_EVENTS[event].placeholders)) {
      expect(template.body).toContain(`{{${name}}}`);
    }
    expect([...findUnknownPlaceholders(event, template.subject), ...findUnknownPlaceholders(event, template.body)]).toEqual([]);
    expect(filled.subject).not.toBe('');
    expect(filled.subject + filled.body).not.toContain('{{');
  });
});

describe('sampleValues', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('shows an Invite that expires when one made today does, never on a day in the past', () => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-02-26T23:30:00Z'));

    expect(sampleValues(EmailEvent.INVITE_SENT, BASE_URL)['expires_on']).toBe('5 March 2027');
  });
});

describe('findUnknownPlaceholders', () => {
  it.each(['{{dataset_name}} and {{reason}}', '{{ dataset_name }}', '{{&nbsp;dataset_name&nbsp;}}', '{{{dataset_name}}}'])(
    'gives nothing for the known placeholders in %s',
    text => {
      expect(findUnknownPlaceholders(EmailEvent.LOAD_FAILED, text)).toEqual([]);
    },
  );

  it.each([
    '<style>@media (max-width:600px){p{color:red}}</style><p>{{dataset_name}}</p>',
    '<STYLE type="text/css">@supports (color:red){@media print{p{color:red}}}</STYLE >',
    '<style>@media print{p{color:red}}',
  ])('takes the }} that ends a CSS rule for no placeholder in %s', text => {
    expect(findUnknownPlaceholders(EmailEvent.LOAD_FAILED, text)).toEqual([]);
  });

  it.each([
    ['<style>@media print{p{color:{{typo}}}}</style>', ['{{typo}}']],
    ['<style>p{color:{{dataset_name}</style>', ['{{']],
    ['<style>@media print{p{color:red}}</style><p>dataset_name}}</p>', ['}}']],
  ])('still reports the unknown or unclosed placeholders in and after the CSS of %s', (text, expected) => {
    expect(findUnknownPlaceholders(EmailEvent.LOAD_FAILED, text)).toEqual(expected);
  });

  it.each([
    ['{{typo}} and again {{typo}}', ['{{typo}}']],
    ['{{reason}}', ['{{reason}}']],
    ['{{}}', ['{{}}']],
    ['{{constructor}}', ['{{constructor}}']],
    ['Hello {{ there', ['{{']],
    ['A lone }} here', ['}}']],
    ['{{<b>dataset</b>_name}}', ['{{<b>dataset</b>_name}}']],
  ])('reports the unknown or unclosed placeholders in %s', (text, expected) => {
    expect(findUnknownPlaceholders(EmailEvent.LOAD_FINISHED, text)).toEqual(expected);
  });

  it.each(['{{', '{{a', '{{&nbsp;', '<style', '<style>', '<style>{{', '<style></style>'])(
    'stays fast on 100,000 characters of %s',
    text => {
      const long = text.repeat(Math.ceil(100_000 / text.length));
      const start = Date.now();

      findUnknownPlaceholders(EmailEvent.LOAD_FAILED, long);

      expect(Date.now() - start).toBeLessThan(1000);
    },
  );
});

describe('fillTemplate', () => {
  const template = { subject: 'Failed: {{name}}', body: '<p title="{{name}}">{{name}}: {{ reason }}</p>' };

  it('escapes the values in the body, which is HTML, and not in the subject, which is plain text', () => {
    expect(fillTemplate(template, { name: `<b>"K" & 'G'</b>`, reason: 'none' })).toEqual({
      subject: `Failed: <b>"K" & 'G'</b>`,
      body:
        '<p title="&lt;b&gt;&quot;K&quot; &amp; &#39;G&#39;&lt;/b&gt;">' + '&lt;b&gt;&quot;K&quot; &amp; &#39;G&#39;&lt;/b&gt;: none</p>',
    });
  });

  it('keeps the lines of a value in the body, and puts the subject on one line', () => {
    const filled = fillTemplate({ subject: '{{name}}', body: '{{name}}' }, { name: 'one\r\ntwo\nthree' });

    expect(filled).toEqual({ subject: 'one two three', body: 'one<br>two<br>three' });
  });

  it('takes a value as it is, even one that looks like a placeholder or a replacement pattern', () => {
    expect(fillTemplate(template, { name: '{{reason}} $& $1', reason: 'secret' }).subject).toBe('Failed: {{reason}} $& $1');
  });

  it('fills a placeholder with the spaces an editor writes as &nbsp;', () => {
    expect(fillTemplate({ subject: 'Failed', body: '<p>In&nbsp;{{&nbsp;name&nbsp;}}</p>' }, { name: 'Kenya' }).body).toBe(
      '<p>In&nbsp;Kenya</p>',
    );
  });

  it.each(['{{typo}}', '{{constructor}}', '{{}}', '{name}'])('leaves %s as it is, which no value belongs to', text => {
    expect(fillTemplate({ subject: text, body: text }, { name: 'Kenya' })).toEqual({ subject: text, body: text });
  });
});
