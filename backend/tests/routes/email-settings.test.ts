import { beforeEach, describe, expect, it } from '@jest/globals';
import { StatusCodes } from 'http-status-codes';
import request from 'supertest';
import { app } from '../../src/app';
import { EMAIL_SETTINGS_CONFIG_ID } from '../../src/constants/constants';
import { JsonStorage } from '../../src/entities/JsonStorage';
import { DEFAULT_EMAIL_TEMPLATES } from '../../src/jobs/notification-email/emailTemplates';
import type { EmailSettings, EmailSettingsView } from '../../src/types/EmailSettings';
import { EmailEvent } from '../../src/types/enums';
import { getEntityManager } from '../../src/utils/data-source';
import { getDataAdminToken, getMachineToken, getSuperAdminToken, getUserToken } from '../helper';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const read = (token: string) => request(app).get('/email-settings').set(auth(token));
const save = (token: string, body: object) => request(app).put('/email-settings').set(auth(token)).send(body);

const stored = async (): Promise<unknown> =>
  (await (await getEntityManager()).getRepository(JsonStorage).findOneBy({ id: EMAIL_SETTINGS_CONFIG_ID }))?.data;

const settingsOf = ({ enabled, admin_recipients, user_events, templates }: EmailSettingsView): EmailSettings => ({
  enabled,
  admin_recipients,
  user_events,
  templates,
});

const template = (subject: string, body = '<p>The load failed.</p>') => ({ subject, body });

const SETTINGS: EmailSettings = {
  enabled: true,
  admin_recipients: [{ email: 'ops@example.com', events: [EmailEvent.LOAD_FINISHED, EmailEvent.LOAD_FAILED] }],
  user_events: { 'access-request-decided': true, 'user-request-closed': false, 'invite-sent': true },
  templates: {
    'load-failed': template('Failed: {{dataset_name}}', '<p>{{reason}}</p><p><a href="{{dataset_link}}">Open</a></p>'),
    'invite-sent': template('Come in', '<p>{{invite_link}} until {{ expires_on }}</p>'),
  },
};

const ALL_OFF = { 'access-request-decided': false, 'user-request-closed': false, 'invite-sent': false };

const EVENTS = [
  ['load-finished', 'Load finished', 'admin', ['dataset_name', 'dataset_link']],
  ['load-failed', 'Load failed', 'admin', ['dataset_name', 'dataset_link', 'reason']],
  ['user-request-arrived', 'User Request arrived', 'admin', ['request_kind', 'dataset_names', 'request_link']],
  ['access-request-decided', 'Access Request decided', 'user', ['decisions', 'request_link']],
  ['user-request-closed', 'User Request closed', 'user', ['request_kind', 'admin_message', 'request_link']],
  ['invite-sent', 'Invite sent', 'user', ['invite_link', 'expires_on']],
] as const;

describe('Email settings', () => {
  let superAdmin: string;

  beforeEach(async () => {
    superAdmin = await getSuperAdminToken();
  });

  describe('who may call', () => {
    const refused: [string, () => Promise<string> | string][] = [
      ['a data admin', getDataAdminToken],
      ['a plain user', () => getUserToken('jane-sub', 'jane@example.com')],
      ['a Machine caller', () => getMachineToken('loader')],
    ];

    it('lets a super-admin read and save', async () => {
      expect((await read(superAdmin)).statusCode).toBe(StatusCodes.OK);
      expect((await save(superAdmin, SETTINGS)).statusCode).toBe(StatusCodes.OK);
    });

    it.each(refused)('refuses %s, and saves nothing', async (_, tokenOf) => {
      const token = await tokenOf();

      expect((await read(token)).statusCode).toBe(StatusCodes.FORBIDDEN);
      expect((await save(token, SETTINGS)).statusCode).toBe(StatusCodes.FORBIDDEN);
      expect(await stored()).toBeUndefined();
    });

    it('refuses a caller with no token, and saves nothing', async () => {
      expect((await request(app).get('/email-settings')).statusCode).toBe(StatusCodes.UNAUTHORIZED);
      expect((await request(app).put('/email-settings').send(SETTINGS)).statusCode).toBe(StatusCodes.UNAUTHORIZED);
      expect(await stored()).toBeUndefined();
    });

    it('refuses a Plugin token on the read, even for a plugin listed as admin', async () => {
      process.env.PLUGIN_TOKEN_SECRET = 'a-plugin-token-secret-of-at-least-32-characters';
      process.env.CORE_PUBLIC_URL = 'https://api.example/api/v1';
      process.env.PLUGIN_TOKEN_ADMIN_PLUGINS = 'zones-plugin';
      const minted = await request(app).post('/api/v1/plugins/zones-plugin/token').set(auth(superAdmin));
      expect(minted.statusCode).toBe(StatusCodes.OK);

      const res = await read(minted.body.access_token);

      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
      expect(res.body.detail).toBe('This route does not accept a Plugin token');
    });
  });

  describe('reading before the first save', () => {
    it('has everything off, nobody on the list and no changed template', async () => {
      const res = await read(superAdmin);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(settingsOf(res.body)).toEqual({ enabled: false, admin_recipients: [], user_events: ALL_OFF, templates: {} });
      expect(res.body.updated_at).toBeNull();
      expect(res.body.can_send).toBe(false);
    });

    it('lists the six events in order, with their placeholders and default templates', async () => {
      const res = await read(superAdmin);

      expect(res.body.events).toEqual(
        EVENTS.map(([event, name, audience, placeholders]) => ({
          event,
          name,
          audience,
          placeholders: placeholders.map(placeholder => ({ name: placeholder, description: expect.any(String) })),
          default_template: DEFAULT_EMAIL_TEMPLATES[event as EmailEvent],
        })),
      );
      expect(res.body.events[1].default_template.subject).toBe('Load failed: {{dataset_name}}');
    });

    it.each([
      [true, 'SoilHive <no-reply@example.org>'],
      [false, 'SoilHive'],
      [false, undefined],
    ])('says can_send %s with a mail server, the app address and SMTP_FROM %s', async (expected, from) => {
      process.env.SMTP_HOST = 'smtp.example.com';
      process.env.APP_BASE_URL = 'https://app.example.org';
      if (from !== undefined) process.env.SMTP_FROM = from;

      expect((await read(superAdmin)).body.can_send).toBe(expected);
    });
  });

  describe('saving', () => {
    it('answers with what was saved, and reads it back', async () => {
      const res = await save(superAdmin, SETTINGS);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(settingsOf(res.body)).toEqual(SETTINGS);
      expect(res.body.events).toHaveLength(EVENTS.length);
      expect((await read(superAdmin)).body).toEqual(res.body);
    });

    it('stores only the four settings keys, and takes them back unchanged', async () => {
      await save(superAdmin, SETTINGS);
      const before = (await read(superAdmin)).body;

      const res = await save(superAdmin, settingsOf(before));

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({ ...before, updated_at: expect.any(String) });
      expect(await stored()).toStrictEqual(SETTINGS);
    });

    it('replaces the settings as a whole', async () => {
      await save(superAdmin, SETTINGS);
      const empty: EmailSettings = { enabled: false, admin_recipients: [], user_events: {}, templates: {} };

      const res = await save(superAdmin, empty);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(settingsOf(res.body)).toEqual({ ...empty, user_events: ALL_OFF });
      expect(await stored()).toEqual({ ...empty, user_events: ALL_OFF });
    });

    it('puts back the default of an event left out of templates, and only that one', async () => {
      await save(superAdmin, SETTINGS);
      const { 'invite-sent': invite } = SETTINGS.templates;

      const res = await save(superAdmin, { ...SETTINGS, templates: { 'invite-sent': invite } });

      expect(res.body.templates).toEqual({ 'invite-sent': invite });
      expect((await read(superAdmin)).body.templates).toEqual({ 'invite-sent': invite });
    });

    it.each([
      ['a body that is only an image', '<p><img src="https://example.org/banner.png" alt="Load failed"></p>'],
      ['text after CSS and comments', '<!-- <style> --><style>/* <p> */ p{color:red}</style><!-- <p>Old</p> -->Failed'],
    ])('takes %s', async (_, body) => {
      const res = await save(superAdmin, { ...SETTINGS, templates: { 'load-failed': template('Failed', body) } });

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.templates['load-failed'].body).toBe(body);
    });

    it('saves addresses in lowercase, subjects on one line and missing switches as off', async () => {
      const res = await save(superAdmin, {
        enabled: false,
        admin_recipients: [{ email: 'Ops.Team@Example.COM', events: [] }],
        user_events: { 'invite-sent': true },
        templates: { 'load-failed': template('  Load failed:\n\t {{dataset_name}}  ') },
      });

      expect(res.statusCode).toBe(StatusCodes.OK);
      const expected: EmailSettings = {
        enabled: false,
        admin_recipients: [{ email: 'ops.team@example.com', events: [] }],
        user_events: { ...ALL_OFF, 'invite-sent': true },
        templates: { 'load-failed': template('Load failed: {{dataset_name}}') },
      };
      expect(settingsOf(res.body)).toEqual(expected);
      expect(await stored()).toEqual(expected);
    });
  });

  describe('a save from settings read earlier', () => {
    const LEFT = { email: 'left@example.com', events: [EmailEvent.USER_REQUEST_ARRIVED as const] };
    const withLeft: EmailSettings = { ...SETTINGS, admin_recipients: [LEFT, ...SETTINGS.admin_recipients] };

    it('goes ahead while nobody saved since, the first save included', async () => {
      const first = await save(superAdmin, { ...SETTINGS, updated_at: null });
      const second = await save(superAdmin, { ...withLeft, updated_at: first.body.updated_at });

      expect([first.statusCode, second.statusCode]).toEqual([StatusCodes.OK, StatusCodes.OK]);
      expect(second.body.updated_at > first.body.updated_at).toBe(true);
      expect((await read(superAdmin)).body).toEqual(second.body);
      expect(await stored()).toStrictEqual(withLeft);
    });

    it('goes ahead with the same time written in another way', async () => {
      const { updated_at } = (await save(superAdmin, SETTINGS)).body;

      const res = await save(superAdmin, { ...withLeft, updated_at: updated_at.replace('Z', '000+00:00') });

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(await stored()).toStrictEqual(withLeft);
    });

    it('is a 409 Conflict with null once there are saved settings', async () => {
      await save(superAdmin, SETTINGS);

      expect((await save(superAdmin, { ...withLeft, updated_at: null })).statusCode).toBe(StatusCodes.CONFLICT);
      expect(await stored()).toStrictEqual(SETTINGS);
    });

    it('is a 409 Conflict once someone saved, and does not bring back a removed address', async () => {
      const { updated_at } = (await save(superAdmin, withLeft)).body;
      await save(superAdmin, { ...SETTINGS, updated_at });

      const res = await save(superAdmin, { ...withLeft, enabled: false, updated_at });

      expect(res.statusCode).toBe(StatusCodes.CONFLICT);
      expect(await stored()).toStrictEqual(SETTINGS);
    });

    it('lets only one of two first saves through', async () => {
      const both = await Promise.all([SETTINGS, withLeft].map(body => save(superAdmin, { ...body, updated_at: null })));

      expect(both.map(res => res.statusCode).sort()).toEqual([StatusCodes.OK, StatusCodes.CONFLICT]);
      const kept = both.find(res => res.statusCode === StatusCodes.OK)!;
      expect(await stored()).toStrictEqual(settingsOf(kept.body));
    });

    it('goes ahead without updated_at, as when restoring a backup', async () => {
      await save(superAdmin, withLeft);

      expect((await save(superAdmin, SETTINGS)).statusCode).toBe(StatusCodes.OK);
      expect(await stored()).toStrictEqual(SETTINGS);
    });
  });

  describe('refusing a save', () => {
    const withTemplate = (subject: string, body?: string) => ({ templates: { 'load-failed': template(subject, body) } });
    const withRecipients = (...admin_recipients: object[]) => ({ admin_recipients });
    const recipient = (email: string, events: string[] = []) => ({ email, events });

    const expectRefused = async (body: object) => {
      await save(superAdmin, SETTINGS);

      // The bad bodies turn the main switch off where they can, so a partial save would show
      const res = await save(superAdmin, body);

      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(await stored()).toEqual(SETTINGS);
      return res.body.detail as string;
    };

    it.each<[string, object, string]>([
      ['a placeholder typo in the subject', withTemplate('Failed: {{typo}}'), '{{typo}}'],
      ["another event's placeholder", withTemplate('Failed', '<p>{{invite_link}}</p>'), '{{invite_link}}'],
      ['an unclosed placeholder', withTemplate('Failed', '<p>{{reason</p>'), 'unclosed placeholders: {{'],
      ['a blank subject', withTemplate('   '), 'the subject is blank'],
      ['an empty editor body', withTemplate('Failed', '<p><br></p>'), 'the body has no content'],
      ['a body with only CSS', withTemplate('Failed', '<style>p{color:red}</style><p><br></p>'), 'the body has no content'],
      ['a body with only CSS that is not closed', withTemplate('Failed', '<p></p><style>p{color:red}'), 'the body has no content'],
      ['a body with only a comment', withTemplate('Failed', '<!-- <p>Old</p><img src="a.png"> --><p></p>'), 'the body has no content'],
      ['a body with only spaces', withTemplate('Failed', '<p>&nbsp;&#160;&#xA0;\u00a0 </p>'), 'the body has no content'],
    ])('refuses %s', async (_, change, problem) => {
      const detail = await expectRefused({ ...SETTINGS, enabled: false, ...change });

      expect(detail).toContain('Email Template "Load failed"');
      expect(detail).toContain(problem);
    });

    it('names a typo in the body and lists the placeholders of the event', async () => {
      const detail = await expectRefused({ ...SETTINGS, enabled: false, ...withTemplate('Failed', '<p>{{typo}}</p>') });

      expect(detail).toBe(
        'Email Template "Load failed": the body has unknown or unclosed placeholders: {{typo}}. ' +
          'Its placeholders are {{dataset_name}}, {{dataset_link}}, {{reason}}',
      );
    });

    it('refuses the same address twice, without repeating it', async () => {
      const twice = withRecipients(recipient('ops@example.com'), recipient('OPS@Example.com'));

      const detail = await expectRefused({ ...SETTINGS, enabled: false, ...twice });

      expect(detail).toBe('Admin Recipient 2 has the same address as Admin Recipient 1');
    });

    it.each<[string, object]>([
      ['an address that is not one', withRecipients(recipient('not-an-address'))],
      ['two addresses in one string', withRecipients(recipient('one@example.com, two@example.com'))],
      ['a user-side event for an Admin Recipient', withRecipients(recipient('ops@example.com', ['invite-sent']))],
      ['a template for an unknown event', { templates: { 'load-started': template('Started') } }],
      ['an unknown key', { can_send: true }],
      ['enabled as a string', { enabled: 'true' }],
      ['an updated_at that is not a time', { updated_at: 'yesterday' }],
    ])('refuses %s', async (_, change) => {
      await expectRefused({ ...SETTINGS, enabled: false, ...change });
    });

    it.each(['enabled', 'admin_recipients', 'user_events', 'templates'])('refuses a body without %s', async key => {
      const body = Object.fromEntries(Object.entries({ ...SETTINGS, enabled: false }).filter(([name]) => name !== key));

      await expectRefused(body);
    });
  });
});
