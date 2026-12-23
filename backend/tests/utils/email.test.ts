import net from 'net';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { canSendEmail, errorCodeOf, isPermanentRejection, sendEmail, warnIfEmailSetupIncomplete } from '../../src/utils/email';
import { log } from '../../src/utils/logger';
import { SmtpServer, startSmtpServer, useSmtpServer } from '../smtp-server';

const message = { to: 'jane@example.com', subject: 'Load failed: Kenya', html: '<p>Hello</p>', attachments: [] };

const sendError = async (): Promise<unknown> => {
  try {
    await sendEmail(message);
  } catch (error) {
    return error;
  }
  throw new Error('The email was sent');
};

describe('canSendEmail', () => {
  it.each([
    [true, 'smtp.example.org', 'https://soilhive.example', undefined],
    [false, undefined, 'https://soilhive.example', undefined],
    [false, '', 'https://soilhive.example', undefined],
    [false, 'smtp.example.org', undefined, undefined],
    [false, 'smtp.example.org', 'not a URL', undefined],
    [false, 'smtp.example.org', 'https://soilhive.example', '/a b'],
  ])('is %s with SMTP_HOST %s, APP_BASE_URL %s and APP_BASE_PATH %s', (expected, host, baseUrl, basePath) => {
    if (host !== undefined) process.env.SMTP_HOST = host;
    if (baseUrl !== undefined) process.env.APP_BASE_URL = baseUrl;
    if (basePath !== undefined) process.env.APP_BASE_PATH = basePath;
    expect(canSendEmail()).toBe(expected);
  });
});

describe('warnIfEmailSetupIncomplete', () => {
  const warnings = (env: Record<string, string>) => {
    Object.assign(process.env, env);
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
    warnIfEmailSetupIncomplete();
    const messages = warn.mock.calls.map(([text]) => text);
    warn.mockRestore();
    return messages;
  };

  it('says nothing for a deployment that sends no email, or one fully set up', () => {
    expect(warnings({})).toEqual([]);
    expect(warnings({ SMTP_HOST: 'smtp', SMTP_FROM: 'a@example.org', APP_BASE_URL: 'https://soilhive.example' })).toEqual([]);
  });

  it('names each setting that stops the emails', () => {
    expect(warnings({ SMTP_HOST: 'smtp' })).toEqual([expect.stringContaining('APP_BASE_URL'), expect.stringContaining('SMTP_FROM')]);
  });

  it('says that a path in APP_BASE_URL is ignored, as the frontend does', () => {
    const env = { SMTP_HOST: 'smtp', SMTP_FROM: 'a@example.org', APP_BASE_URL: 'https://soilhive.example/app' };
    expect(warnings(env)).toEqual([expect.stringContaining('APP_BASE_PATH')]);
  });
});

describe('sendEmail', () => {
  let server: SmtpServer;

  beforeEach(async () => {
    server = await startSmtpServer();
    useSmtpServer(server);
  });

  afterEach(async () => {
    await server.close();
  });

  it('sends from SMTP_FROM, with no sign-in when SMTP_USER is unset', async () => {
    await sendEmail(message);

    expect(server.emails).toHaveLength(1);
    expect(server.emails[0]).toMatchObject({ from: 'no-reply@example.org', to: ['jane@example.com'] });
    expect(server.emails[0]!.content).toContain('From: SoilHive <no-reply@example.org>');
    expect(server.emails[0]!.content).toContain('Subject: Load failed: Kenya');
    expect(server.credentials).toEqual([]);
  });

  it('signs in with SMTP_USER and SMTP_PASSWORD', async () => {
    process.env.SMTP_USER = 'mailer';
    process.env.SMTP_PASSWORD = 'secret';

    await sendEmail(message);

    expect(server.credentials).toEqual(['\0mailer\0secret']);
    expect(server.emails).toHaveLength(1);
  });

  // Only `false` turns it off, so a typo can't
  it.each([undefined, '', 'true', 'no'])(
    'sends nothing, password included, without encryption when SMTP_REQUIRE_TLS is %s',
    async value => {
      if (value === undefined) delete process.env.SMTP_REQUIRE_TLS;
      else process.env.SMTP_REQUIRE_TLS = value;
      process.env.SMTP_USER = 'mailer';
      process.env.SMTP_PASSWORD = 'secret';

      // The server said 502, so the email is not retried
      expect(isPermanentRejection(await sendError())).toBe(true);
      expect(server.credentials).toEqual([]);
      expect(server.emails).toHaveLength(0);
    },
  );

  it('leaves the email to a retry when the server has no encryption for now', async () => {
    delete process.env.SMTP_REQUIRE_TLS;
    server.answers.STARTTLS = '454 4.7.0 TLS not available';

    expect(isPermanentRejection(await sendError())).toBe(false);
    expect(server.emails).toHaveLength(0);
  });

  it('never reads one address as a list', async () => {
    await sendEmail({ ...message, to: 'jane@example.com, joe@example.com' }).catch(() => {});

    expect(server.emails.flatMap(({ to }) => to)).not.toContain('joe@example.com');
  });

  // nodemailer before 10.6.8 wrote such a domain as another one, xn--acom-0w1b, that anyone could register
  it('never turns a domain that is not valid into another one', async () => {
    await sendEmail({ ...message, to: 'jane@a⒈com' }).catch(() => {});

    expect(server.emails.flatMap(({ to }) => to).join()).not.toContain('xn--');
  });

  it.each([
    ['SMTP_HOST', ''],
    ['SMTP_FROM', ''],
    // nodemailer would send this one with an empty sender
    ['SMTP_FROM', 'SoilHive'],
  ] as const)('refuses to send with %s set to "%s"', async (name, value) => {
    process.env[name] = value;

    await expect(sendEmail(message)).rejects.toThrow(name);
    expect(server.connections).toBe(0);
  });

  it.each([
    ['a mailbox that does not exist', { RCPT: '550 5.1.1 No such user' }, true],
    ['a refused sender', { MAIL: '553 5.7.1 Sender not allowed' }, true],
    ['refused content', { DATA: '554 5.7.1 Rejected as spam' }, true],
    ['a refused connection greeting', { CONNECT: '554 5.7.1 Not welcome' }, true],
    ['a mailbox that is busy', { RCPT: '450 4.2.0 Try again later' }, false],
    ['a full mailbox', { DATA: '452 4.2.2 Mailbox full' }, false],
    ['a server that is closing', { CONNECT: '421 4.3.2 Shutting down' }, false],
  ])('tells whether %s is permanent', async (_, answers, expected) => {
    Object.assign(server.answers, answers);

    expect(isPermanentRejection(await sendError())).toBe(expected);
    expect(server.emails).toHaveLength(0);
  });

  it.each([
    ['535 5.7.8 Authentication failed', true],
    ['454 4.7.0 Temporary authentication failure', false],
  ])('tells whether a sign-in answered with %s is permanent', async (answer, expected) => {
    process.env.SMTP_USER = 'mailer';
    process.env.SMTP_PASSWORD = 'wrong';
    server.answers.AUTH = answer;

    expect(isPermanentRejection(await sendError())).toBe(expected);
  });

  it('gives the server the 10 minutes SMTP allows to confirm an email', async () => {
    const setTimeout = jest.spyOn(net.Socket.prototype, 'setTimeout');

    await sendEmail(message);

    // The connection has a shorter wait of its own, set first
    const waits = setTimeout.mock.calls.map(([ms]) => ms).filter(ms => ms > 0);
    setTimeout.mockRestore();
    expect(waits.at(-1)).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it('returns the answer of the mail server once it has taken the email', async () => {
    expect(await sendEmail(message)).toBe('250 Taken');
  });

  it('gives the socket the shorter wait it is asked for', async () => {
    const setTimeout = jest.spyOn(net.Socket.prototype, 'setTimeout');

    await sendEmail(message, { socketTimeoutMs: 5_000 });

    const waits = setTimeout.mock.calls.map(([ms]) => ms).filter(ms => ms > 0);
    setTimeout.mockRestore();
    expect(waits.at(-1)).toBe(5_000);
  });

  it('fails after the socket wait when the server takes the connection but never answers', async () => {
    const silent = net.createServer(socket => {
      socket.on('error', () => {});
      // Reads what it gets, so it sees the client hang up
      socket.resume();
      socket.write('220 silent ESMTP\r\n');
    });
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    process.env.SMTP_PORT = String((silent.address() as net.AddressInfo).port);

    const error = await sendEmail(message, { socketTimeoutMs: 200 }).catch(error => error);

    // Never settles if the client keeps the connection open
    await new Promise(resolve => silent.close(resolve));
    expect(error).toMatchObject({ code: 'ETIMEDOUT' });
    expect(errorCodeOf(error)).toBeUndefined();
  });

  it('takes a server that is down as temporary', async () => {
    await server.close();

    expect(isPermanentRejection(await sendError())).toBe(false);
  });
});
