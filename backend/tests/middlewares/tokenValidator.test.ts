import { describe, it, expect, beforeEach, jest, afterEach } from '@jest/globals';
import jwt from 'jsonwebtoken';
import { INTERNAL_REQUEST_TOKEN_PAYLOAD } from '../../src/constants/constants';
import { TOKEN_ISSUER, TokenScopes } from '../../src/types/enums';
import { getPasswordGrantKey, signPasswordGrantToken } from '../../src/utils/password-grant-key';
import { createSignedPath } from '../../src/utils/presigned-url';
import { getDataSource } from '../../src/utils/data-source';

const IDP = 'https://idp.example/realms/soilhive';

// The Sign-in email lookup reads through customData.entityManager: this one finds no row
const noSignInEmails = { query: async () => [] };

// Helper: build a minimal mock Express Request
function makeRequest(authHeader?: string, entityManager: unknown = noSignInEmails): any {
  return {
    headers: authHeader ? { authorization: authHeader } : {},
    customData: { entityManager },
  };
}

// Helper: sign an HS256 token with SELF_SIGNING_SECRET and a kid in the JWT header — an internal-request
// token, or an IdP token where jwks-rsa is mocked to return the secret.
function signTestToken(payload: any, opts: { expiresIn?: number; kid?: string } = {}): string {
  const secret = process.env.SELF_SIGNING_SECRET!;
  const signOptions: jwt.SignOptions = {
    algorithm: 'HS256',
    header: { kid: opts.kid ?? 'kid' } as any,
  };
  if (opts.expiresIn !== undefined) {
    signOptions.expiresIn = opts.expiresIn;
  }
  return jwt.sign(payload, secret, signOptions);
}

// ---------------------------------------------------------------------------
// NONE mode
// ---------------------------------------------------------------------------

describe('tokenValidator — NONE mode (auth not configured)', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;

  beforeEach(async () => {
    jest.resetModules();
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'none' }) },
    }));
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  it('throws 401 with the "no auth configured" message', async () => {
    await expect(tokenValidator(makeRequest(), [])).rejects.toMatchObject({
      message: 'No authentication system has been configured in the platform',
      status: 401,
    });
  });
});

// ---------------------------------------------------------------------------
// PASSWORD mode
// ---------------------------------------------------------------------------

describe('tokenValidator — PASSWORD mode', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;

  beforeEach(async () => {
    jest.resetModules();
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'password' }) },
    }));
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns false when no Authorization header is present', async () => {
    expect(await tokenValidator(makeRequest(), [])).toBe(false);
  });

  it('returns false when Authorization header contains no token', async () => {
    expect(await tokenValidator(makeRequest('Bearer '), [])).toBe(false);
  });

  it('throws 401 on a token string that cannot be decoded (header decode failure)', async () => {
    // No dots in the string → jwt.decode returns null
    await expect(tokenValidator(makeRequest('Bearer notajwtatall'), [])).rejects.toMatchObject({
      message: 'Invalid token: header decode failure',
      status: 401,
    });
  });

  it('throws 401 when the JWT header contains no kid', async () => {
    // jwt.sign without a custom header produces { alg, typ } — no kid
    const tokenNoKid = jwt.sign({ sub: 'u1', scope: 'super-admin' }, process.env.SELF_SIGNING_SECRET!, {
      algorithm: 'HS256',
    });
    await expect(tokenValidator(makeRequest(`Bearer ${tokenNoKid}`), [])).rejects.toMatchObject({
      message: 'Invalid token: no kid',
      status: 401,
    });
  });

  it('returns true for an internal-request token (signed with SELF_SIGNING_SECRET)', async () => {
    const internalToken = signTestToken(INTERNAL_REQUEST_TOKEN_PAYLOAD, { kid: TokenScopes.INTERNAL_REQUEST });
    expect(await tokenValidator(makeRequest(`Bearer ${internalToken}`), [])).toBe(true);
  });

  it('rejects an HS256 token under any kid other than internal-request', async () => {
    // The pre-ES256 Password-grant token shape
    const token = signTestToken({ sub: 'u1', scope: 'super-admin' }, { expiresIn: 3600 });
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toMatchObject({
      message: 'Invalid token: unknown kid',
      status: 401,
    });
  });

  it('rejects an HS256 token carrying the Password-grant kid', async () => {
    const token = signTestToken({ sub: 'u1', scope: 'super-admin' }, { kid: getPasswordGrantKey().kid, expiresIn: 3600 });
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toMatchObject({
      message: 'Invalid token: invalid algorithm',
      status: 401,
    });
  });

  it('rejects a Password-grant token signed before the secret rotated', async () => {
    const currentSecret = process.env.SELF_SIGNING_SECRET;
    process.env.SELF_SIGNING_SECRET = 'previous-secret';
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin' }, 3600);
    process.env.SELF_SIGNING_SECRET = currentSecret;
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toMatchObject({
      message: 'Invalid token: unknown kid',
      status: 401,
    });
  });

  it('rejects a download token by its kid, not by its claims (docs/adr/0080)', async () => {
    const token = new URL(createSignedPath('/files/myfile.csv'), 'http://localhost').searchParams.get('token')!;
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toMatchObject({
      message: 'Invalid token: unknown kid',
      status: 401,
    });
  });

  it('validates a regular token with no scope requirements and attaches it to req.customData', async () => {
    const payload = { iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' };
    const token = signPasswordGrantToken(payload, 3600);
    const req = makeRequest(`Bearer ${token}`);

    expect(await tokenValidator(req, [])).toBe(true);
    expect(req.customData.token.sub).toBe('u1');
    expect(req.customData.token.raw).toBe(token);
  });

  it('validates successfully when the token scope satisfies a required scope', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' }, 3600);
    expect(await tokenValidator(makeRequest(`Bearer ${token}`), ['super-admin'])).toBe(true);
  });

  it('throws 403 when the token scope does not satisfy any required scope', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'data-admin', email: 'u1@test.com' }, 3600);
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), ['super-admin'])).rejects.toMatchObject({
      status: 403,
    });
  });

  it('throws 401 when the decoded token has no sub claim', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, scope: 'super-admin', email: 'u1@test.com' }, 3600);
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toMatchObject({
      message: 'Invalid token: no sub',
      status: 401,
    });
  });

  it('validates successfully when the decoded token has no email claim', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin' }, 3600);
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).resolves.toBe(true);
  });

  it('throws "Token has expired" for an already-expired token', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' }, -1);
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toThrow('Token has expired');
  });

  it('throws "Invalid token: ..." for a token with a tampered signature', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' }, 3600);
    const tampered = token.slice(0, -5) + 'XXXXX';
    await expect(tokenValidator(makeRequest(`Bearer ${tampered}`), [])).rejects.toThrow(/^Invalid token: /);
  });

  it('isSuperAdmin === true and isDataAdmin === false when scope is super-admin', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' }, 3600);
    const req = makeRequest(`Bearer ${token}`);
    await tokenValidator(req, []);
    expect(req.customData.token.isSuperAdmin).toBe(true);
    expect(req.customData.token.isDataAdmin).toBe(false);
  });

  it('isDataAdmin === true and isSuperAdmin === false when scope is data-admin', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'data-admin', email: 'u1@test.com' }, 3600);
    const req = makeRequest(`Bearer ${token}`);
    await tokenValidator(req, []);
    expect(req.customData.token.isDataAdmin).toBe(true);
    expect(req.customData.token.isSuperAdmin).toBe(false);
  });

  it('wraps a jwt.verify error as "Invalid token: ..."', async () => {
    // After resetModules(), the tokenValidator and this import() share the same fresh
    // jsonwebtoken instance. Spying on its .default.verify patches the function used internally.
    const { default: jwtDefault } = await import('jsonwebtoken');
    jest.spyOn(jwtDefault as any, 'verify').mockImplementation((_token, _key, _options, callback: any) => {
      callback(new Error('verify failed'));
    });

    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' }, 3600);
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toMatchObject({
      message: 'Invalid token: verify failed',
      status: 401,
    });
  });
});

// ---------------------------------------------------------------------------
// OIDC mode — happy path
// ---------------------------------------------------------------------------

describe('tokenValidator — OIDC mode, successful JWKS lookup', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;

  beforeEach(async () => {
    jest.resetModules();
    process.env.OIDC_JWKS_URL = 'https://example.com/.well-known/jwks.json';
    process.env.OIDC_AUTHORITY = IDP;
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'oidc' }) },
    }));
    // Mock jwks-rsa to return SELF_SIGNING_SECRET as the "public key" so that
    // jwt.verify can still validate the HS256 test tokens we create.
    jest.doMock('jwks-rsa', () =>
      jest.fn(() => ({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        getSigningKey: (_kid: string, cb: Function) => cb(null, { getPublicKey: () => process.env.SELF_SIGNING_SECRET }),
      })),
    );
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  it('validates a token by fetching the signing key from JWKS', async () => {
    const token = signTestToken({ iss: IDP, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' }, { expiresIn: 3600 });
    expect(await tokenValidator(makeRequest(`Bearer ${token}`), [])).toBe(true);
  });

  it('rejects a Password-grant token, whose key is trusted in PASSWORD mode only', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin' }, 3600);
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toMatchObject({ status: 401 });
  });

  it('reuses the same JWKS client instance across multiple calls', async () => {
    // The jwks-rsa module was loaded (and cached) by tokenValidator's import above.
    // Re-importing it here fetches the same cached instance from the module registry.
    const { default: jwksRsa } = await import('jwks-rsa');
    const token = signTestToken({ iss: IDP, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' }, { expiresIn: 3600 });
    await tokenValidator(makeRequest(`Bearer ${token}`), []);
    await tokenValidator(makeRequest(`Bearer ${token}`), []);
    // The constructor should only be called once; the module-level client is reused.
    expect(jwksRsa).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// OIDC mode — JWKS error
// ---------------------------------------------------------------------------

describe('tokenValidator — OIDC mode, JWKS key retrieval failure', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;

  beforeEach(async () => {
    jest.resetModules();
    process.env.OIDC_JWKS_URL = 'https://example.com/.well-known/jwks.json';
    process.env.OIDC_AUTHORITY = IDP;
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'oidc' }) },
    }));
    jest.doMock('jwks-rsa', () =>
      jest.fn(() => ({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        getSigningKey: (_kid: string, cb: Function) => cb(new Error('JWKS fetch failed'), null),
      })),
    );
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  it('throws when JWKS returns an error for the kid lookup', async () => {
    const token = signTestToken({ iss: IDP, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' }, { expiresIn: 3600 });
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toThrow('Invalid token: JWKS fetch failed');
  });
});

// ---------------------------------------------------------------------------
// OIDC mode — getPublicKey throws
// ---------------------------------------------------------------------------

describe('tokenValidator — OIDC mode, getPublicKey throws', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;

  beforeEach(async () => {
    jest.resetModules();
    process.env.OIDC_JWKS_URL = 'https://example.com/.well-known/jwks.json';
    process.env.OIDC_AUTHORITY = IDP;
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'oidc' }) },
    }));
    jest.doMock('jwks-rsa', () =>
      jest.fn(() => ({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        getSigningKey: (_kid: string, cb: Function) =>
          cb(null, {
            getPublicKey: () => {
              throw new Error('key format unsupported');
            },
          }),
      })),
    );
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  it('throws when getPublicKey throws during signing key extraction', async () => {
    const token = signTestToken({ iss: IDP, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' }, { expiresIn: 3600 });
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toThrow('Invalid token: key format unsupported');
  });
});

// ---------------------------------------------------------------------------
// OIDC mode — internal-request kid skips JWKS lookup
// ---------------------------------------------------------------------------

describe('tokenValidator — OIDC mode, internal-request kid skips JWKS lookup', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;
  let getSigningKeySpy: ReturnType<typeof jest.fn>;

  beforeEach(async () => {
    jest.resetModules();
    process.env.OIDC_JWKS_URL = 'https://example.com/.well-known/jwks.json';
    process.env.OIDC_AUTHORITY = IDP;
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'oidc' }) },
    }));
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    getSigningKeySpy = jest.fn((_kid: string, cb: Function) => cb(new Error('unexpected JWKS call'), null));
    jest.doMock('jwks-rsa', () => jest.fn(() => ({ getSigningKey: getSigningKeySpy })));
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  it('does not call getSigningKey when token kid equals TokenScopes.INTERNAL_REQUEST', async () => {
    const token = signTestToken(
      { iss: TOKEN_ISSUER, sub: 'u1', scope: 'super-admin', email: 'u1@test.com' },
      { kid: TokenScopes.INTERNAL_REQUEST, expiresIn: 3600 },
    );
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).resolves.toBe(true);
    expect(getSigningKeySpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// OIDC mode — missing OIDC_JWKS_URL
// ---------------------------------------------------------------------------

describe('tokenValidator — OIDC mode, OIDC_JWKS_URL not set', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;

  beforeEach(async () => {
    jest.resetModules();
    delete process.env.OIDC_JWKS_URL;
    process.env.OIDC_AUTHORITY = IDP;
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'oidc' }) },
    }));
    jest.doMock('jwks-rsa', () => jest.fn());
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  it('throws an assertion error when OIDC_JWKS_URL is missing', async () => {
    const token = signTestToken({ iss: IDP, sub: 'u1', scope: 'super-admin' }, { expiresIn: 3600 });
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toThrow(
      'Invalid token: Missing environment variable: OIDC_JWKS_URL',
    );
  });
});

// ---------------------------------------------------------------------------
// Plugin tokens, in PASSWORD and OIDC mode alike (docs/adr/0065)
// ---------------------------------------------------------------------------

describe.each(['password', 'oidc'])('tokenValidator — Plugin tokens in %s mode', authMode => {
  const CORE_PUBLIC_URL = 'https://api.example/api/v1';
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;
  let signPlugin: (claims: object) => string;

  beforeEach(async () => {
    jest.resetModules();
    process.env.OIDC_JWKS_URL = 'https://example.com/.well-known/jwks.json';
    process.env.PLUGIN_TOKEN_SECRET = 'a-plugin-token-secret-of-at-least-32-characters';
    process.env.CORE_PUBLIC_URL = CORE_PUBLIC_URL;
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode }) },
    }));
    // A Plugin token's kid must never reach the IdP
    jest.doMock('jwks-rsa', () =>
      jest.fn(() => ({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        getSigningKey: (_kid: string, cb: Function) => cb(new Error('unknown kid at the IdP'), null),
      })),
    );
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
    const { getPluginTokenKey, signPluginToken } = await import('../../src/utils/plugin-token-key');
    signPlugin = claims =>
      signPluginToken(getPluginTokenKey()!, {
        iss: CORE_PUBLIC_URL,
        aud: 'plugin:zones',
        sub: 'user@example.com',
        exp: Math.floor(Date.now() / 1000) + 60,
        ...claims,
      });
  });

  const pluginRequest = (token: string, method = 'GET', schema: object | null = {}) => ({
    ...makeRequest(`Bearer ${token}`),
    method,
    openapi: schema ? { schema } : undefined,
  });

  it('accepts a GET as the user, without admin rights, whatever the claims say', async () => {
    const req = pluginRequest(
      signPlugin({ scope: 'super-admin data-admin internal-request', email: 'other@example.com', gty: 'client_credentials' }),
    );

    expect(await tokenValidator(req, [])).toBe(true);
    expect(req.customData.token).toMatchObject({
      sub: 'user@example.com',
      pluginId: 'zones',
      scope: '',
      isSuperAdmin: false,
      isDataAdmin: false,
      isInternalRequest: false,
    });
    // The Subject is sub: no claim may redirect it
    expect(req.customData.token.email).toBeUndefined();
    expect(req.customData.token.gty).toBeUndefined();
  });

  it('keeps only super-admin and data-admin for a listed plugin, never internal-request', async () => {
    process.env.PLUGIN_TOKEN_ADMIN_PLUGINS = 'zones';
    const req = pluginRequest(signPlugin({ scope: 'internal-request data-admin super-admin-ish' }));

    expect(await tokenValidator(req, ['data-admin'])).toBe(true);
    expect(req.customData.token).toMatchObject({ scope: 'data-admin', isDataAdmin: true, isSuperAdmin: false, isInternalRequest: false });
  });

  it('refuses a scoped route with a 403, not a TypeError', async () => {
    await expect(tokenValidator(pluginRequest(signPlugin({})), ['super-admin'])).rejects.toMatchObject({ status: 403 });
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses %s before the token is attached', async method => {
    const req = pluginRequest(signPlugin({}), method);
    await expect(tokenValidator(req, [])).rejects.toMatchObject({ status: 403, message: 'A Plugin token only reads' });
    expect(req.customData.token).toBeUndefined();
  });

  it.each([
    ['a route that denies Plugin tokens', { 'x-plugin-token-denied': true }],
    ['no matched route', null],
  ])('refuses %s', async (_, schema) => {
    const req = pluginRequest(signPlugin({}), 'GET', schema);
    await expect(tokenValidator(req, [])).rejects.toMatchObject({ status: 403, message: 'This route does not accept a Plugin token' });
    expect(req.customData.token).toBeUndefined();
  });

  it('refuses every Plugin token once CORE_PUBLIC_URL is unset', async () => {
    const token = signPlugin({});
    delete process.env.CORE_PUBLIC_URL;
    await expect(tokenValidator(pluginRequest(token), [])).rejects.toMatchObject({ status: 401 });
  });
});

// ---------------------------------------------------------------------------
// Issuer and audience (docs/adr/0064)
// ---------------------------------------------------------------------------

describe('tokenValidator — the issuer of platform-issued tokens', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;

  beforeEach(async () => {
    jest.resetModules();
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'password' }) },
    }));
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  it.each([
    ['another issuer', { iss: 'https://elsewhere.example' }],
    ['no issuer', {}],
  ])('rejects a Password-grant token with %s, though the key signed it', async (_, claims) => {
    const token = signPasswordGrantToken({ sub: 'u1', scope: 'super-admin', ...claims }, 3600);
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toMatchObject({
      message: expect.stringMatching(/^Invalid token: jwt issuer invalid/),
      status: 401,
    });
  });

  it('rejects an internal-request token with another issuer', async () => {
    const token = signTestToken({ ...INTERNAL_REQUEST_TOKEN_PAYLOAD, iss: 'someone-else' }, { kid: TokenScopes.INTERNAL_REQUEST });
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).rejects.toMatchObject({ status: 401 });
  });
});

describe('tokenValidator — the issuer and audience of IdP tokens', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;
  const idpToken = (claims: object) => signTestToken({ sub: 'u1', scope: 'user', ...claims }, { expiresIn: 3600 });

  beforeEach(async () => {
    jest.resetModules();
    process.env.OIDC_JWKS_URL = 'https://example.com/.well-known/jwks.json';
    process.env.OIDC_AUTHORITY = IDP;
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'oidc' }) },
    }));
    jest.doMock('jwks-rsa', () =>
      jest.fn(() => ({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        getSigningKey: (_kid: string, cb: Function) => cb(null, { getPublicKey: () => process.env.SELF_SIGNING_SECRET }),
      })),
    );
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  it.each([IDP, `${IDP}/`])('accepts the issuer %s, with or without a trailing slash', async iss => {
    await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss })}`), [])).resolves.toBe(true);
  });

  it('accepts an OIDC_AUTHORITY set with a trailing slash', async () => {
    process.env.OIDC_AUTHORITY = `${IDP}/`;
    await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss: IDP })}`), [])).resolves.toBe(true);
  });

  it('rejects a token from another realm or provider', async () => {
    await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss: 'https://idp.example/realms/other' })}`), [])).rejects.toMatchObject({
      message: expect.stringMatching(/^Invalid token: jwt issuer invalid/),
      status: 401,
    });
  });

  it('accepts every issuer OIDC_ISSUER lists, as well as OIDC_AUTHORITY', async () => {
    process.env.OIDC_ISSUER = 'https://login.example/realms/soilhive, http://keycloak.internal/realms/soilhive';
    await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss: 'http://keycloak.internal/realms/soilhive' })}`), [])).resolves.toBe(
      true,
    );
    // Listing a Machine caller's issuer must never refuse the browser's
    await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss: IDP })}`), [])).resolves.toBe(true);
    await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss: 'https://idp.example/realms/other' })}`), [])).rejects.toMatchObject({
      status: 401,
    });
  });

  it('rejects every IdP token when no issuer is configured, rather than skipping the check', async () => {
    delete process.env.OIDC_AUTHORITY;
    await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss: IDP })}`), [])).rejects.toMatchObject({
      message: 'Invalid token: no issuer is configured to check it against',
      status: 401,
    });
  });

  it('does not check the audience while OIDC_AUDIENCE is unset', async () => {
    await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss: IDP, aud: 'account' })}`), [])).resolves.toBe(true);
  });

  describe('with OIDC_AUDIENCE', () => {
    beforeEach(() => {
      process.env.OIDC_AUDIENCE = 'soilhive-api, soilhive';
    });

    it.each([['soilhive-api'], [['account', 'soilhive']]])('accepts the audience %j', async aud => {
      await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss: IDP, aud })}`), [])).resolves.toBe(true);
    });

    it.each([
      ['an audience for another client', { aud: 'account' }],
      ['no audience', {}],
    ])('rejects a token with %s', async (_, claims) => {
      await expect(tokenValidator(makeRequest(`Bearer ${idpToken({ iss: IDP, ...claims })}`), [])).rejects.toMatchObject({
        message: expect.stringMatching(/^Invalid token: jwt audience invalid/),
        status: 401,
      });
    });

    it('never asks it of an internal-request token', async () => {
      const token = signTestToken(INTERNAL_REQUEST_TOKEN_PAYLOAD, { kid: TokenScopes.INTERNAL_REQUEST });
      await expect(tokenValidator(makeRequest(`Bearer ${token}`), [])).resolves.toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// Scopes are matched whole (docs/adr/0064)
// ---------------------------------------------------------------------------

describe('tokenValidator — scopes are matched as whole entries', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;
  const flags = (req: any) => ({
    isSuperAdmin: req.customData.token.isSuperAdmin,
    isDataAdmin: req.customData.token.isDataAdmin,
    isInternalRequest: req.customData.token.isInternalRequest,
  });

  beforeEach(async () => {
    jest.resetModules();
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'password' }) },
    }));
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  it.each(['metadata-admin', 'soilhive-super-admin-viewer', 'no-internal-request'])(
    'grants no privilege to a scope that only contains one: %s',
    async scope => {
      const req = makeRequest(`Bearer ${signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: `openid ${scope}` }, 3600)}`);
      expect(await tokenValidator(req, [])).toBe(true);
      expect(flags(req)).toEqual({ isSuperAdmin: false, isDataAdmin: false, isInternalRequest: false });
    },
  );

  it('refuses a scoped route to a scope that only contains the one required', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'metadata-admin' }, 3600);
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), ['data-admin'])).rejects.toMatchObject({ status: 403 });
  });

  it('still grants every scope the list holds', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: 'openid  super-admin data-admin' }, 3600);
    const req = makeRequest(`Bearer ${token}`);
    expect(await tokenValidator(req, ['data-admin'])).toBe(true);
    expect(flags(req)).toEqual({ isSuperAdmin: true, isDataAdmin: true, isInternalRequest: false });
  });

  it('reads a scope sent as an array', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1', scope: ['openid', 'data-admin'] }, 3600);
    const req = makeRequest(`Bearer ${token}`);
    expect(await tokenValidator(req, ['data-admin'])).toBe(true);
    expect(flags(req).isDataAdmin).toBe(true);
  });

  it('answers 403, not a crash, to a token without a scope on a scoped route', async () => {
    const token = signPasswordGrantToken({ iss: TOKEN_ISSUER, sub: 'u1' }, 3600);
    await expect(tokenValidator(makeRequest(`Bearer ${token}`), ['data-admin'])).rejects.toMatchObject({ status: 403 });
  });
});

// ---------------------------------------------------------------------------
// Sign-in emails (docs/adr/0086)
// ---------------------------------------------------------------------------

describe('tokenValidator — Sign-in email', () => {
  let tokenValidator: (req: any, scopes: string[]) => Promise<boolean>;
  const idpToken = (claims: object) => signTestToken({ iss: IDP, sub: 'u1', scope: 'user', ...claims }, { expiresIn: 3600 });

  beforeEach(async () => {
    // Before resetModules, so this is the data source the app and clearDatabase use
    const dataSource = await getDataSource();
    jest.resetModules();
    process.env.OIDC_JWKS_URL = 'https://example.com/.well-known/jwks.json';
    process.env.OIDC_AUTHORITY = IDP;
    jest.doMock('../../src/services/ConfigService', () => ({
      __esModule: true,
      default: { getAuthConfig: jest.fn().mockReturnValue({ authMode: 'oidc' }) },
    }));
    jest.doMock('jwks-rsa', () =>
      jest.fn(() => ({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        getSigningKey: (_kid: string, cb: Function) => cb(null, { getPublicKey: () => process.env.SELF_SIGNING_SECRET }),
      })),
    );
    // A request with no transaction of its own reads through the pool
    jest.doMock('../../src/utils/data-source', () => ({ getDataSource: async () => dataSource }));
    ({ tokenValidator } = await import('../../src/middlewares/tokenValidator'));
  });

  const store = async (sub: string, email: string | null) =>
    (await getDataSource()).query(`INSERT INTO sign_in_emails (sub, email) VALUES ($1, $2)`, [sub, email]);

  const validated = async (token: string, entityManager?: unknown) => {
    const req = makeRequest(`Bearer ${token}`, entityManager ?? (await getDataSource()).manager);
    expect(await tokenValidator(req, [])).toBe(true);
    return req.customData.token;
  };

  it('reads the Sign-in email of a person whose access token has no email', async () => {
    await store('u1', 'jane@example.com');
    expect((await validated(idpToken({}))).signInEmail).toBe('jane@example.com');
    expect((await validated(idpToken({ email: '  ' }))).signInEmail).toBe('jane@example.com');
  });

  it('reads it through the pool when the request has no transaction', async () => {
    await store('u1', 'jane@example.com');
    const req = { headers: { authorization: `Bearer ${idpToken({})}` }, customData: {} } as any;
    expect(await tokenValidator(req, [])).toBe(true);
    expect(req.customData.token.signInEmail).toBe('jane@example.com');
  });

  it('leaves it unset with no row, and with a row that holds no email', async () => {
    expect((await validated(idpToken({}))).signInEmail).toBeUndefined();
    await store('u1', null);
    expect((await validated(idpToken({}))).signInEmail).toBeUndefined();
  });

  it('looks nothing up when the access token carries an email, or for a Machine caller', async () => {
    const query = jest.fn(async () => [{ email: 'jane@example.com' }]);
    expect((await validated(idpToken({ email: 'jane@example.com' }), { query })).signInEmail).toBeUndefined();
    expect((await validated(idpToken({ gty: 'client_credentials', client_id: 'etl' }), { query })).signInEmail).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });

  it('never takes a signInEmail claim', async () => {
    expect((await validated(idpToken({ signInEmail: 'mallory@example.com' }))).signInEmail).toBeUndefined();
    const query = jest.fn(async () => []);
    expect(
      (await validated(idpToken({ email: 'u1@example.com', signInEmail: 'mallory@example.com' }), { query })).signInEmail,
    ).toBeUndefined();
  });
});

describe('verifyIdTokenEmail', () => {
  const CLIENT_ID = 'soilhive-app';
  let verifyIdTokenEmail: (idToken: string, sub: string) => Promise<string | undefined>;
  const idToken = (claims: object) => signTestToken({ iss: IDP, aud: CLIENT_ID, sub: 'u1', ...claims }, { expiresIn: 300 });

  beforeEach(async () => {
    jest.resetModules();
    process.env.OIDC_JWKS_URL = 'https://example.com/.well-known/jwks.json';
    process.env.OIDC_AUTHORITY = IDP;
    process.env.OIDC_CLIENT_ID = CLIENT_ID;
    jest.doMock('jwks-rsa', () =>
      jest.fn(() => ({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        getSigningKey: (_kid: string, cb: Function) => cb(null, { getPublicKey: () => process.env.SELF_SIGNING_SECRET }),
      })),
    );
    ({ verifyIdTokenEmail } = await import('../../src/middlewares/tokenValidator'));
  });

  it('gives the email, normalized', async () => {
    await expect(verifyIdTokenEmail(idToken({ email: ' Jane.Doe@Example.com ' }), 'u1')).resolves.toBe('jane.doe@example.com');
  });

  it('gives none when the id_token has no email, or a blank one', async () => {
    await expect(verifyIdTokenEmail(idToken({}), 'u1')).resolves.toBeUndefined();
    await expect(verifyIdTokenEmail(idToken({ email: '' }), 'u1')).resolves.toBeUndefined();
  });

  it('refuses an id_token for another person', async () => {
    await expect(verifyIdTokenEmail(idToken({ email: 'jane@example.com' }), 'u2')).rejects.toMatchObject({ status: 400 });
  });

  it.each([
    ['another client', { aud: 'other-client' }],
    ['another issuer', { iss: 'https://idp.example/realms/other' }],
  ])('refuses an id_token for %s', async (_case, claims) => {
    await expect(verifyIdTokenEmail(idToken({ email: 'jane@example.com', ...claims }), 'u1')).rejects.toMatchObject({ status: 400 });
  });

  it('refuses an expired id_token', async () => {
    const expired = signTestToken({
      iss: IDP,
      aud: CLIENT_ID,
      sub: 'u1',
      email: 'jane@example.com',
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    await expect(verifyIdTokenEmail(expired, 'u1')).rejects.toMatchObject({ status: 400, message: 'Invalid id_token: jwt expired' });
  });

  it('refuses something that is not a token, and any id_token without OIDC_CLIENT_ID', async () => {
    await expect(verifyIdTokenEmail('not-a-token', 'u1')).rejects.toMatchObject({ status: 400 });
    delete process.env.OIDC_CLIENT_ID;
    await expect(verifyIdTokenEmail(idToken({ email: 'jane@example.com' }), 'u1')).rejects.toMatchObject({ status: 400 });
  });
});
