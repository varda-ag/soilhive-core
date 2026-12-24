import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import http from 'http';
import { AddressInfo } from 'net';
import { StatusCodes } from 'http-status-codes';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { PostgresDriver } from 'typeorm/driver/postgres/PostgresDriver';
import { app } from '../../src/app';
import { getDataSource } from '../../src/utils/data-source';
import { sleep } from '../../src/utils/utils';
import { getMachineToken, getUserToken, getUserTokenWithoutEmail } from '../helper';

const IDP = 'https://idp.example/realms/soilhive';
const CLIENT_ID = 'soilhive-app';

const enablePluginTokens = (): void => {
  process.env.PLUGIN_TOKEN_SECRET = 'a-plugin-token-secret-of-at-least-32-characters';
  process.env.CORE_PUBLIC_URL = 'https://api.example/api/v1/';
};

const rows = async () => (await getDataSource()).query(`SELECT sub, email FROM sign_in_emails ORDER BY sub`);

describe('/me in password mode', () => {
  const getMe = (token: string) => request(app).get('/me').set('Authorization', `Bearer ${token}`);

  it("gives the caller's email", async () => {
    const res = await getMe(getUserToken('jane-sub', ' Jane@Example.com '));
    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toEqual({ email: 'jane@example.com' });
  });

  it('gives null for a person without an email, and for a Machine caller', async () => {
    expect((await getMe(getUserTokenWithoutEmail('jane-sub'))).body).toEqual({ email: null });
    expect((await getMe(getMachineToken('etl'))).body).toEqual({ email: null });
  });

  it('needs a token, and refuses a Plugin token', async () => {
    expect((await request(app).get('/me')).statusCode).toBe(StatusCodes.UNAUTHORIZED);
    const userToken = getUserToken('jane-sub', 'jane@example.com');
    enablePluginTokens();
    const mint = await request(app).post('/plugins/zones-plugin/token').set('Authorization', `Bearer ${userToken}`);
    expect((await getMe(mint.body.access_token)).statusCode).toBe(StatusCodes.FORBIDDEN);
  });

  it('records no Sign-in email', async () => {
    const res = await request(app)
      .put('/me')
      .set('Authorization', `Bearer ${getUserTokenWithoutEmail('jane-sub')}`)
      .send({ id_token: 'an-id-token' });
    expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    expect(await rows()).toEqual([]);
  });

  it('needs an id_token', async () => {
    const res = await request(app)
      .put('/me')
      .set('Authorization', `Bearer ${getUserToken('jane-sub', 'jane@example.com')}`)
      .send({});
    expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
  });
});

// A fresh app, so the token check starts in OIDC mode. We sign tokens HS256 with the test secret,
// which the mocked JWKS client returns as the identity provider's key.
describe('/me in OIDC mode', () => {
  let server: http.Server;
  let freshDataSource: () => Promise<DataSource>;
  let destroyDataSource: () => Promise<void>;
  let warn: jest.Mock<(message: string, attributes?: object) => void>;

  // An `exp` among the claims replaces the expiry
  const sign = (claims: object, expiresIn = 300) =>
    jwt.sign({ iss: IDP, ...claims }, process.env.SELF_SIGNING_SECRET!, {
      algorithm: 'HS256',
      header: { kid: 'idp-kid' } as any,
      ...('exp' in claims ? {} : { expiresIn }),
    });
  const accessToken = (claims: object = {}) => sign({ sub: 'jane-sub', scope: 'openid', ...claims }, 3600);
  const idToken = (claims: object = {}) => sign({ aud: CLIENT_ID, sub: 'jane-sub', ...claims });

  const api = () => request(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const putMe = (token: string, id_token: string) => api().put('/me').set('Authorization', `Bearer ${token}`).send({ id_token });
  const getMe = (token: string) => api().get('/me').set('Authorization', `Bearer ${token}`);

  beforeEach(async () => {
    Object.assign(process.env, {
      OIDC_JWKS_URL: 'https://idp.example/certs',
      OIDC_AUTHORITY: IDP,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_REDIRECT_URI: 'https://app.example',
      OIDC_POST_LOGOUT_REDIRECT_URI: 'https://app.example',
      OIDC_SILENT_REDIRECT_URI: 'https://app.example',
      OIDC_SCOPE: 'openid email',
    });
    jest.resetModules();
    jest.doMock('jwks-rsa', () =>
      jest.fn(() => ({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        getSigningKey: (_kid: string, cb: Function) => cb(null, { getPublicKey: () => process.env.SELF_SIGNING_SECRET }),
      })),
    );
    const { app: freshApp } = await import('../../src/app');
    ({ getDataSource: freshDataSource, destroyDataSource } = await import('../../src/utils/data-source'));
    const { log } = await import('../../src/utils/logger');
    warn = jest.fn();
    log.warn = warn;
    server = http.createServer(freshApp);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    // A GET rolls back after its response is sent (transaction.ts), and destroy() would cut that
    // rollback off: it releases every connected query runner first
    const driver = (await freshDataSource()).driver as PostgresDriver;
    while (driver.connectedQueryRunners.length) await sleep(10);
    await destroyDataSource();
  });

  it('records the Sign-in email, and a token without email then acts under it', async () => {
    const token = accessToken();
    expect((await getMe(token)).body).toEqual({ email: null });

    const res = await putMe(token, idToken({ email: 'Jane@Example.com' }));
    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toEqual({ email: 'jane@example.com' });
    expect(await rows()).toEqual([{ sub: 'jane-sub', email: 'jane@example.com' }]);
    expect((await getMe(token)).body).toEqual({ email: 'jane@example.com' });
  });

  it('grants held by the Sign-in email reach the person', async () => {
    await (
      await getDataSource()
    ).query(`INSERT INTO entitlements (id, data) VALUES ('jane@example.com', '{"datasets": {"ds-1": ["preview"]}}')`);
    const token = accessToken();
    const entitlements = () => api().get('/entitlements?scope=datasets').set('Authorization', `Bearer ${token}`);
    expect((await entitlements()).body).toEqual({});

    await putMe(token, idToken({ email: 'jane@example.com' }));
    expect((await entitlements()).body).toEqual({ 'ds-1': ['preview'] });
  });

  it('keeps preferences under the Sign-in email, once there is one', async () => {
    const token = accessToken();
    const preferences = () => api().get('/me/preferences').set('Authorization', `Bearer ${token}`);
    expect((await preferences()).statusCode).toBe(StatusCodes.FORBIDDEN);

    await putMe(token, idToken({ email: 'jane@example.com' }));
    const res = await api().patch('/me/preferences').set('Authorization', `Bearer ${token}`).send({ notification_emails: false });
    expect(res.statusCode).toBe(StatusCodes.OK);
    expect((await preferences()).body).toEqual({ notification_emails: false });
    expect(await (await getDataSource()).query(`SELECT subject FROM preferences`)).toEqual([{ subject: 'jane@example.com' }]);
  });

  it('replaces a changed email, and records none when the id_token has none', async () => {
    const token = accessToken();
    await putMe(token, idToken({ email: 'jane@example.com' }));
    await putMe(token, idToken({ email: 'jane.doe@example.com' }));
    expect(await rows()).toEqual([{ sub: 'jane-sub', email: 'jane.doe@example.com' }]);

    expect((await putMe(token, idToken())).body).toEqual({ email: null });
    expect(await rows()).toEqual([{ sub: 'jane-sub', email: null }]);
    expect((await getMe(token)).body).toEqual({ email: null });
  });

  it('lets two people share one email', async () => {
    await putMe(accessToken(), idToken({ email: 'shared@example.com' }));
    await putMe(accessToken({ sub: 'john-sub' }), idToken({ sub: 'john-sub', email: 'shared@example.com' }));
    expect(await rows()).toEqual([
      { sub: 'jane-sub', email: 'shared@example.com' },
      { sub: 'john-sub', email: 'shared@example.com' },
    ]);
  });

  it('puts the email claim first, and warns when the Sign-in email differs from it without naming the person', async () => {
    warn.mockClear();
    const token = accessToken({ email: 'jane@example.com' });
    expect((await putMe(token, idToken({ email: 'jane@example.com' }))).body).toEqual({ email: 'jane@example.com' });
    expect(warn).not.toHaveBeenCalled();

    expect((await putMe(token, idToken({ email: 'other@example.com' }))).body).toEqual({ email: 'jane@example.com' });
    expect(warn).toHaveBeenCalledWith('The access token email differs from the Sign-in email', {
      sign_in_email: 'different',
    });
    expect((await getMe(token)).body).toEqual({ email: 'jane@example.com' });

    await putMe(token, idToken());
    expect(warn).toHaveBeenLastCalledWith('The access token email differs from the Sign-in email', {
      sign_in_email: 'none',
    });
  });

  it.each([
    ['for another person', { sub: 'john-sub' }],
    ['for another client', { aud: 'other-client' }],
    ['from another issuer', { iss: 'https://idp.example/realms/other' }],
    ['expired', { exp: Math.floor(Date.now() / 1000) - 60 }],
  ])('refuses an id_token %s', async (_case, claims) => {
    const res = await putMe(accessToken(), idToken({ email: 'jane@example.com', ...claims }));
    expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    expect(await rows()).toEqual([]);
  });

  it('refuses a Machine caller', async () => {
    const machine = accessToken({ sub: 'etl-sub', gty: 'client_credentials', client_id: 'etl' });
    const res = await putMe(machine, idToken({ sub: 'etl-sub', email: 'etl@example.com' }));
    expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    expect(await rows()).toEqual([]);
  });

  it("puts the Sign-in email in a Plugin token's sub", async () => {
    enablePluginTokens();
    const token = accessToken();
    await putMe(token, idToken({ email: 'jane@example.com' }));
    const res = await api().post('/plugins/zones-plugin/token').set('Authorization', `Bearer ${token}`);
    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(jwt.decode(res.body.access_token)).toMatchObject({ sub: 'jane@example.com' });
  });
});
