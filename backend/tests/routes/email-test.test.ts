import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { StatusCodes } from 'http-status-codes';
import request from 'supertest';
import { app } from '../../src/app';
import { EMAIL_SETTINGS_CONFIG_ID, FRONTEND_LOGO_CONFIG_ID } from '../../src/constants/constants';
import { JsonStorage } from '../../src/entities/JsonStorage';
import { DEFAULT_EMAIL_TEMPLATES } from '../../src/jobs/notification-email/emailTemplates';
import FileService from '../../src/services/FileService';
import { initPgBoss, PG_BOSS_SCHEMA, stopPgBoss } from '../../src/services/PgBoss';
import type { EmailTemplate } from '../../src/types/EmailSettings';
import { EmailEvent, JobQueues, TOKEN_ISSUER } from '../../src/types/enums';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import * as emailUtils from '../../src/utils/email';
import { log } from '../../src/utils/logger';
import { signPasswordGrantToken } from '../../src/utils/password-grant-key';
import { getDataAdminToken, getSuperAdminToken, getUserToken } from '../helper';
import { SmtpServer, startSmtpServer, useSmtpServer } from '../smtp-server';

const CALLER = 'super-admin@localhost';
const PNG = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
const ROUTES = ['/email-preview', '/email-test'] as const;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const post = (path: string, token: string, body: object) => request(app).post(path).set(auth(token)).send(body);

const save = async (id: string, data: object) => (await getEntityManager()).getRepository(JsonStorage).save({ id, data });
const saveTemplate = (event: EmailEvent, template: EmailTemplate) =>
  save(EMAIL_SETTINGS_CONFIG_ID, { enabled: false, admin_recipients: [], user_events: {}, templates: { [event]: template } });

/** The HTML of an email with no attachment, as the mail app would read it. */
const htmlOf = (content: string): string => {
  const headersEnd = content.indexOf('\r\n\r\n');
  const headers = content.slice(0, headersEnd);
  expect(headers).toContain('Content-Type: text/html');
  expect(headers).toContain('Content-Transfer-Encoding: quoted-printable');
  return content
    .slice(headersEnd + 4)
    .replaceAll('\r\n..', '\r\n.')
    .replaceAll('=\r\n', '')
    .replace(/(?:=[0-9A-F]{2})+/g, bytes => Buffer.from(bytes.replaceAll('=', ''), 'hex').toString('utf8'));
};

const sameLineEndings = (text: string) => text.replaceAll('\r\n', '\n').trimEnd();

let server: SmtpServer;
let superAdmin: string;

beforeAll(async () => {
  await initPgBoss();
});

afterAll(async () => {
  await stopPgBoss();
});

beforeEach(async () => {
  superAdmin = await getSuperAdminToken();
  server = await startSmtpServer();
  useSmtpServer(server);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await server.close();
});

describe.each(ROUTES)('who may call POST %s', route => {
  const body = { event: EmailEvent.LOAD_FAILED };

  it.each([
    ['a data admin', getDataAdminToken],
    ['a user', async () => getUserToken('jane-sub', 'jane@example.com')],
  ])('refuses %s with a 403 Forbidden, and sends nothing', async (_, token) => {
    const res = await post(route, await token(), body);

    expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    expect(server.connections).toBe(0);
  });

  it('refuses a call with no token with a 401 Unauthorized, and sends nothing', async () => {
    const res = await request(app).post(route).send(body);

    expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    expect(server.connections).toBe(0);
  });
});

describe.each(ROUTES)('the template check of POST %s', route => {
  it.each([
    ['an unknown placeholder in the subject', { subject: 'Failed: {{typo}}', body: '<p>Failed</p>' }],
    ['an unknown placeholder in the body', { subject: 'Failed', body: '<p>{{admin_message}}</p>' }],
    ['an unclosed placeholder', { subject: 'Failed', body: '<p>{{reason</p>' }],
    ['a blank subject', { subject: '   ', body: '<p>Failed</p>' }],
    ['an empty body', { subject: 'Failed', body: '' }],
    ['a body with tags only', { subject: 'Failed', body: '<p> &nbsp; </p>' }],
  ])('answers a 400 Bad Request to %s, and sends nothing', async (_, template) => {
    const res = await post(route, superAdmin, { event: EmailEvent.LOAD_FAILED, template });

    expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    expect(server.connections).toBe(0);
  });
});

describe('POST /email-preview', () => {
  const preview = (body: object) => post('/email-preview', superAdmin, body);

  it.each(Object.values(EmailEvent))('fills every placeholder of the default template of %s', async event => {
    const res = await preview({ event });

    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body.subject).not.toContain('{{');
    expect(res.body.html).not.toContain('{{');
    expect(server.connections).toBe(0);
  });

  it('escapes a sample value in the html, not in the subject', async () => {
    const template = { subject: '{{dataset_name}}: {{reason}}', body: '<p>{{dataset_name}}: {{reason}}</p>' };

    const res = await preview({ event: EmailEvent.LOAD_FAILED, template });

    expect(res.body.subject).toBe('Soils of Kenya & Uganda: The file "samples.csv" has no rows');
    expect(res.body.html).toContain('<p>Soils of Kenya &amp; Uganda: The file &quot;samples.csv&quot; has no rows</p>');
  });

  it('uses the given template without saving it', async () => {
    const template = { subject: 'Not saved: {{dataset_name}}', body: '<p>Not saved</p>' };

    const res = await preview({ event: EmailEvent.LOAD_FAILED, template });

    expect(res.body.subject).toBe('Not saved: Soils of Kenya & Uganda');
    expect(res.body.html).toContain('<p>Not saved</p>');
    expect(await (await getEntityManager()).getRepository(JsonStorage).findOneBy({ id: EMAIL_SETTINGS_CONFIG_ID })).toBeNull();
  });

  it('uses the saved template when none is given', async () => {
    await saveTemplate(EmailEvent.LOAD_FAILED, { subject: 'Saved: {{dataset_name}}', body: '<p>Saved body</p>' });

    const res = await preview({ event: EmailEvent.LOAD_FAILED });

    expect(res.body.subject).toBe('Saved: Soils of Kenya & Uganda');
    expect(res.body.html).toContain('<p>Saved body</p>');
  });

  it('puts the logo of Look and Feel inside the html', async () => {
    await save(FRONTEND_LOGO_CONFIG_ID, { fileKey: 'logo.png', bytes: PNG.toString('base64') });

    const res = await preview({ event: EmailEvent.LOAD_FAILED });

    expect(res.body.html).toContain(`src="data:image/png;base64,${PNG.toString('base64')}"`);
    expect(res.body.html).not.toContain('cid:');
  });

  it('works on a deployment that cannot send email', async () => {
    delete process.env.SMTP_HOST;
    delete process.env.APP_BASE_URL;

    const res = await preview({ event: EmailEvent.LOAD_FAILED });

    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body.html).toContain('https://soilhive.example/admin/');
  });

  it.each(Object.values(EmailEvent))('shows the same html as the email of %s that is sent', async event => {
    const template = { ...DEFAULT_EMAIL_TEMPLATES[event] };
    template.body += '\n<p>São Tomé = 100% "sure", in a line that is long enough to be cut in two when it is sent by email.</p>';

    const shown = await preview({ event, template });
    const tested = await post('/email-test', superAdmin, { event, template });

    expect(tested.body.result).toBe('sent');
    expect(sameLineEndings(htmlOf(server.emails[0]!.content))).toBe(sameLineEndings(shown.body.html));
  });
});

describe('POST /email-test', () => {
  const body = { event: EmailEvent.LOAD_FAILED };
  const send = (token = superAdmin) => post('/email-test', token, body);

  const countJobs = async (): Promise<number> => {
    const [{ count }] = await (
      await getDataSource()
    ).query(`SELECT count(*)::int AS count FROM ${PG_BOSS_SCHEMA}.job WHERE name = $1`, [JobQueues.NOTIFICATION_EMAIL]);
    return count;
  };

  it("sends one email to the caller only, with the main switch off and no queued job, and answers with the server's answer", async () => {
    const jobs = await countJobs();

    const res = await send();

    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toEqual({ result: 'sent', to: CALLER, answer: '250 Taken' });
    expect(server.emails).toHaveLength(1);
    expect(server.emails[0]!.to).toEqual([CALLER]);
    expect(await countJobs()).toBe(jobs);
  });

  it('does not let the caller choose the address', async () => {
    const res = await post('/email-test', superAdmin, { ...body, to: 'jane@example.com' });

    expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    expect(server.connections).toBe(0);
  });

  it.each([
    ['a wrong sign-in', 'AUTH', '535 5.7.8 Authentication failed'],
    ['a temporary error', 'RCPT', '450 4.2.0 Greylisted'],
    ['a permanent error', 'RCPT', '550 5.1.1 No such user'],
  ] as const)('answers `refused` with the text of the server on %s', async (_, command, answer) => {
    process.env.SMTP_USER = 'mailer';
    process.env.SMTP_PASSWORD = 'wrong';
    server.answers[command] = answer;

    const res = await send();

    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toEqual({ result: 'refused', to: CALLER, answer: expect.stringContaining(answer) });
    expect(server.emails).toHaveLength(0);
  });

  it('answers `failed` when the server is down', async () => {
    await server.close();

    const res = await send();

    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toEqual({ result: 'failed', to: CALLER, answer: expect.stringMatching(/./) });
    expect(server.emails).toHaveLength(0);
  });

  it.each([
    ['SMTP_HOST', undefined],
    ['APP_BASE_URL', undefined],
    ['SMTP_FROM', undefined],
    ['SMTP_FROM', 'SoilHive'],
  ])('answers a 409 Conflict that names %s when it is %s', async (name, value) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;

    const res = await send();

    expect(res.statusCode).toBe(StatusCodes.CONFLICT);
    expect(res.body.detail).toContain(name);
    expect(server.connections).toBe(0);
  });

  it('refuses a super-admin whose token has no email with a 403 Forbidden', async () => {
    const token = signPasswordGrantToken({ sub: 'no-email-sub', scope: 'super-admin', iss: TOKEN_ISSUER }, 3600);

    const res = await send(token);

    expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    expect(res.body.email_required).toBe(true);
    expect(server.connections).toBe(0);
  });

  it('never logs the full address after a refusal', async () => {
    const spies = (['debug', 'info', 'warn', 'error'] as const).map(level => jest.spyOn(log, level).mockImplementation(() => {}));
    server.answers.RCPT = `550 5.1.1 <${CALLER}>: No such user ${CALLER}`;

    const res = await send();

    expect(res.body.answer).toContain(CALLER);
    const written = JSON.stringify(spies.map(spy => spy.mock.calls));
    expect(written).toContain('550 5.1.1');
    expect(written).not.toContain(CALLER);
  });

  it('gives the mail server 10 seconds, less than the 15 a gateway gives the request', async () => {
    const sendEmail = jest.spyOn(emailUtils, 'sendEmail');

    const res = await send();

    expect(res.body.result).toBe('sent');
    expect(sendEmail).toHaveBeenCalledWith(expect.anything(), { timeoutMs: 10_000 });
  });

  it('holds no transaction while it waits for the mail server', async () => {
    const countIdleInTransaction = async (): Promise<number> => {
      const [{ count }] = await (
        await getDataSource()
      ).query(
        `SELECT count(*)::int AS count FROM pg_stat_activity
         WHERE datname = current_database() AND state = 'idle in transaction' AND query ~ $1`,
        // The whole name: testschema_1 is also the start of another worker's testschema_10
        [`${process.env.POSTGRES_SCHEMA}\\y`],
      );
      return count;
    };
    const counts: number[] = [];
    // The preview does hold one: it shows that the count can see it
    const getLogo = FileService.getLogo;
    const logoSpy = jest.spyOn(FileService, 'getLogo').mockImplementation(async (...args) => {
      counts.push(await countIdleInTransaction());
      return getLogo.apply(FileService, args);
    });
    await post('/email-preview', superAdmin, body);
    logoSpy.mockRestore();
    jest.spyOn(emailUtils, 'sendEmail').mockImplementation(async () => {
      counts.push(await countIdleInTransaction());
      return '250 Taken';
    });

    const res = await send();

    expect(res.body.result).toBe('sent');
    expect(counts).toEqual([1, 0]);
  });
});
