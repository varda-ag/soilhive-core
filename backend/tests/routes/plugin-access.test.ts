import { beforeEach, describe, expect, it } from '@jest/globals';
import { StatusCodes } from 'http-status-codes';
import request from 'supertest';
import { app } from '../../src/app';
import { resetPluginTokenRateLimit } from '../../src/services/PluginTokenService';
import { getDataAdminToken, getSuperAdminToken, getUserToken } from '../helper';

const PLUGIN_ID = 'zones-plugin';
const ALICE = 'alice@example.com';
const BOB = 'bob@example.com';

// getUserToken resets the test env, so tokens are signed before the settings are applied
const enablePluginTokens = (): void => {
  process.env.PLUGIN_TOKEN_SECRET = 'a-plugin-token-secret-of-at-least-32-characters';
  process.env.CORE_PUBLIC_URL = 'https://api.example/api/v1/';
};

const access = (token?: string, pluginId = PLUGIN_ID) => {
  const req = request(app).get(`/api/v1/plugins/${pluginId}/access`);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};

const getList = (token: string, pluginId = PLUGIN_ID) =>
  request(app).get(`/api/v1/plugins/${pluginId}/entitlements`).set('Authorization', `Bearer ${token}`);

const putList = (token: string, body: object, pluginId = PLUGIN_ID) =>
  request(app).put(`/api/v1/plugins/${pluginId}/entitlements`).set('Authorization', `Bearer ${token}`).send(body);

const mint = (token: string, pluginId = PLUGIN_ID) =>
  request(app).post(`/api/v1/plugins/${pluginId}/token`).set('Authorization', `Bearer ${token}`);

describe('Restricted Plugins', () => {
  let adminToken: string;
  let aliceToken: string;
  let bobToken: string;

  beforeEach(async () => {
    resetPluginTokenRateLimit();
    adminToken = await getSuperAdminToken();
    aliceToken = getUserToken('alice-id', ALICE);
    bobToken = getUserToken('bob-id', BOB);
    enablePluginTokens();
  });

  const restrict = async (emails: string[], pluginId = PLUGIN_ID): Promise<void> => {
    const res = await putList(adminToken, { restricted: true, emails }, pluginId);
    expect(res.statusCode).toBe(StatusCodes.OK);
  };

  describe('GET /plugins/{pluginId}/access', () => {
    it('opens a plugin with no list to everyone, signed-out callers included', async () => {
      for (const token of [undefined, aliceToken]) {
        const res = await access(token);
        expect(res.statusCode).toBe(StatusCodes.OK);
        expect(res.body).toEqual({ allowed: true, restricted: false });
      }
    });

    it('admits only the people on the list, never an admin who is not on it', async () => {
      await restrict([ALICE]);

      expect((await access(aliceToken)).body).toEqual({ allowed: true, restricted: true });
      for (const token of [bobToken, adminToken, undefined]) {
        expect((await access(token)).body).toEqual({ allowed: false, restricted: true });
      }
    });

    it('admits nobody when the list is empty', async () => {
      await restrict([]);
      expect((await access(aliceToken)).body).toEqual({ allowed: false, restricted: true });
    });

    it('answers for each plugin on its own', async () => {
      await restrict([ALICE]);
      expect((await access(bobToken, 'other-plugin')).body).toEqual({ allowed: true, restricted: false });
    });

    it('lets a Plugin token ask about its own plugin only', async () => {
      await restrict([ALICE]);
      const pluginToken = (await mint(aliceToken)).body.access_token;

      expect((await access(pluginToken)).body).toEqual({ allowed: true, restricted: true });
      expect((await access(pluginToken, 'other-plugin')).statusCode).toBe(StatusCodes.FORBIDDEN);
    });
  });

  describe('GET and PUT /plugins/{pluginId}/entitlements', () => {
    it('stores emails in lowercase, once each, sorted', async () => {
      const res = await putList(adminToken, { restricted: true, emails: ['Bob@Example.com', ALICE, 'ALICE@example.com'] });

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({ restricted: true, emails: [ALICE, BOB] });
      expect((await getList(adminToken)).body).toEqual({ restricted: true, emails: [ALICE, BOB] });
      expect((await access(bobToken)).body.allowed).toBe(true);
    });

    it('lists an open plugin as open, with no emails', async () => {
      expect((await getList(adminToken)).body).toEqual({ restricted: false, emails: [] });
    });

    it('keeps the plugin Restricted when the last email is removed', async () => {
      await restrict([ALICE]);
      await restrict([]);

      expect((await getList(adminToken)).body).toEqual({ restricted: true, emails: [] });
      expect((await access(aliceToken)).body.allowed).toBe(false);
    });

    it('removes the list when the plugin is opened', async () => {
      await restrict([ALICE]);
      const res = await putList(adminToken, { restricted: false, emails: [] });

      expect(res.body).toEqual({ restricted: false, emails: [] });
      expect((await getList(adminToken)).body).toEqual({ restricted: false, emails: [] });
      expect((await access(bobToken)).body).toEqual({ allowed: true, restricted: false });
    });

    it('refuses to open a plugin while keeping emails', async () => {
      const res = await putList(adminToken, { restricted: false, emails: [ALICE] });
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it.each(['everyone', 'alice-sub', 'not an email'])('refuses %p on the list', async entry => {
      const res = await putList(adminToken, { restricted: true, emails: [entry] });
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('is for Privileged callers only', async () => {
      expect((await getList(aliceToken)).statusCode).toBe(StatusCodes.FORBIDDEN);
      expect((await putList(aliceToken, { restricted: true, emails: [ALICE] })).statusCode).toBe(StatusCodes.FORBIDDEN);

      const dataAdminToken = await getDataAdminToken();
      expect((await putList(dataAdminToken, { restricted: true, emails: [ALICE] })).statusCode).toBe(StatusCodes.OK);
    });

    it('refuses a Plugin token', async () => {
      const pluginToken = (await mint(adminToken)).body.access_token;
      const res = await getList(pluginToken);

      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
      expect(res.body.detail).toBe('This route does not accept a Plugin token');
    });

    it('cannot be granted through an Invite', async () => {
      const res = await request(app)
        .post('/api/v1/invites')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ grants: { plugins: { [PLUGIN_ID]: ['read'] } } });
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });
  });

  describe('POST /plugins/{pluginId}/token', () => {
    it('refuses a Plugin token to anyone a Restricted plugin does not admit, admins included', async () => {
      await restrict([ALICE]);

      expect((await mint(aliceToken)).statusCode).toBe(StatusCodes.OK);
      for (const token of [bobToken, adminToken]) {
        const res = await mint(token);
        expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
        expect(res.body.detail).toBe("You are not on this plugin's access list");
      }
    });

    it('still issues tokens for other plugins', async () => {
      await restrict([ALICE]);
      expect((await mint(bobToken, 'other-plugin')).statusCode).toBe(StatusCodes.OK);
    });
  });
});
