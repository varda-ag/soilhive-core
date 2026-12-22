import { describe, expect, it } from '@jest/globals';
import { EMAIL_TEMPLATES, EmailValues, fillTemplate } from '../../../src/jobs/notification-email/emailTemplates';
import { EmailEvent } from '../../../src/types/enums';

const values: EmailValues = {
  [EmailEvent.LOAD_FINISHED]: { dataset_name: 'Kenya', dataset_link: 'https://soilhive.example/admin/datasets/kenya' },
  [EmailEvent.LOAD_FAILED]: {
    dataset_name: 'Kenya',
    dataset_link: 'https://soilhive.example/admin/datasets/kenya',
    reason: 'The file has no rows',
  },
  [EmailEvent.USER_REQUEST_ARRIVED]: {
    request_kind: 'Access to private data',
    dataset_names: 'Kenya, Ghana',
    request_link: 'https://soilhive.example/admin/user-requests/1',
  },
  [EmailEvent.ACCESS_REQUEST_DECIDED]: {
    decisions: 'Kenya: approved\nGhana: denied',
    request_link: 'https://soilhive.example/profile/data-requests/1',
  },
  [EmailEvent.USER_REQUEST_CLOSED]: {
    request_kind: 'More data',
    admin_message: 'We added it last week',
    request_link: 'https://soilhive.example/profile/data-requests/1',
  },
  [EmailEvent.INVITE_SENT]: { invite_link: 'https://soilhive.example/invites/abc', expires_on: '31 January 2027' },
};

describe('EMAIL_TEMPLATES', () => {
  it.each(Object.values(EmailEvent))('has one for %s that shows every value of the event, and nothing else to fill in', event => {
    const { subject, body } = fillTemplate(EMAIL_TEMPLATES[event], values[event]);

    expect(subject).not.toBe('');
    expect(subject + body).not.toMatch(/[{}]/);
    for (const value of Object.values(values[event])) {
      expect(body).toContain(value.replace('\n', '<br>'));
    }
  });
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

  it.each(['{{typo}}', '{{constructor}}', '{{}}', '{name}'])('leaves %s as it is, which no value belongs to', text => {
    expect(fillTemplate({ subject: text, body: text }, { name: 'Kenya' })).toEqual({ subject: text, body: text });
  });
});
