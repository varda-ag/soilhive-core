// useOidcAuth.userManager.test.tsx
//
// Runs useOidcAuth on the real oidc-client-ts UserManager and react-oidc-context provider, which
// OidcAuthProvider.test.tsx mocks away. Some behavior only shows with both:
//   - getUser() sets the accessTokenExpired event to fire again 1 s later for an expired user, so an
//     expiry handler that renewed on every event renewed every second while the login server was out of reach;
//   - which errors the real UserManager throws decides whether Log in may leave the page, and whether a
//     Log in or Log out that cannot reach the IdP says so;
//   - it refuses a renewed user whose `auth_time` changed, so coming back from one of the IdP's account
//     pages takes a new sign-in, and its error says whether the account is gone.
import { type ReactNode } from 'react';
import { renderHook, act } from '@testing-library/react';
import { AuthProvider } from 'react-oidc-context';
import { OidcClient, User, UserManager, WebStorageStateStore } from 'oidc-client-ts';
import { useOidcAuth } from '../../src/auth/useOidcAuth';
import { ACCOUNT_PAGE_OPENED_KEY } from '../../src/auth/useAccountPageReturn';

const mockShowNotification = jest.fn();
jest.mock('hooks/useNotifications', () => ({
  __esModule: true,
  default: () => ({ showNotification: mockShowNotification }),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// useSignInEmail.test.tsx covers GET and PUT /me
jest.mock('../../src/auth/useSignInEmail', () => ({
  useSignInEmail: () => ({ email: null, isHoldingApp: false }),
}));

const AUTHORITY = 'https://idp.example.com/realms/soilhive';
const CLIENT_ID = 'soilhive';
const TOKEN_ENDPOINT = `${AUTHORITY}/protocol/openid-connect/token`;

// `knowsIdpConfig`: given the IdP's configuration, so the UserManager does not fetch it. Without it, the
// UserManager fetches it on first use, as in the app.
const buildUserManager = ({ knowsIdpConfig = true } = {}) =>
  new UserManager({
    authority: AUTHORITY,
    client_id: CLIENT_ID,
    redirect_uri: 'https://app.example.com/',
    silent_redirect_uri: 'https://app.example.com/',
    post_logout_redirect_uri: 'https://app.example.com/',
    automaticSilentRenew: false,
    // As in the app: the sign-out revokes the tokens before it leaves the page.
    revokeTokensOnSignout: true,
    userStore: new WebStorageStateStore({ store: window.localStorage }),
    ...(knowsIdpConfig && {
      metadata: { issuer: AUTHORITY, authorization_endpoint: `${AUTHORITY}/protocol/openid-connect/auth`, token_endpoint: TOKEN_ENDPOINT },
    }),
  });

const USER_KEY = `oidc.user:${AUTHORITY}:${CLIENT_ID}`;

// With a refresh token, so the renew is a request to the token endpoint, as with Keycloak.
const storeUser = ({ expired }: { expired: boolean }) => {
  const user = new User({
    access_token: expired ? 'expired-token' : 'valid-token',
    token_type: 'Bearer',
    refresh_token: 'refresh-token',
    scope: 'openid',
    expires_at: Math.floor(Date.now() / 1000) + (expired ? -60 : 3600),
    profile: { sub: 'user-1', iss: AUTHORITY, aud: CLIENT_ID, exp: 0, iat: 0 },
  });
  localStorage.setItem(USER_KEY, user.toStorageString());
};

const renderUseOidcAuth = (userManager: UserManager) =>
  renderHook(() => useOidcAuth(userManager), {
    wrapper: ({ children }: { children: ReactNode }) => <AuthProvider userManager={userManager}>{children}</AuthProvider>,
  }).result;

const renderWithExpiredUser = () => {
  storeUser({ expired: true });
  const userManager = buildUserManager();
  return { userManager, result: renderUseOidcAuth(userManager) };
};

// What a proxy in front of a stopped IdP sends back.
const serverErrorPage = () => ({
  ok: false,
  status: 503,
  statusText: 'Service Unavailable',
  headers: new Map([['Content-Type', 'text/html']]),
  text: async () => '<html><body>Service Unavailable</body></html>',
});

const loginServerUnreachable = {
  id: 'network_error',
  type: 'error',
  title: 'errors.network_error.title',
  message: 'errors.network_error.login_server_message',
};

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
const tokenRequests = () => fetchMock.mock.calls.filter(([url]) => String(url) === TOKEN_ENDPOINT).length;

// One second per act(): act() holds React updates until it ends, so a longer step would start the
// timers that an update sets up (e.g. the 30 s retry) late.
const advanceSeconds = async (seconds: number) => {
  for (let i = 0; i < seconds; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1_000);
    });
  }
};

beforeEach(() => {
  jest.useFakeTimers();
  mockShowNotification.mockClear();
  // The renew and the sign-in log each request that gets no answer from the IdP.
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  fetchMock = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  global.fetch = fetchMock;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('useOidcAuth with a real UserManager', () => {
  it('renews once, then every 30 seconds, while the login server cannot be reached', async () => {
    renderWithExpiredUser();

    // The expiry event fires about 1 s after the expired user loads, and the wait starts then.
    await advanceSeconds(10);
    expect(tokenRequests()).toBe(1);

    // The 30 s retry.
    await advanceSeconds(25);
    expect(tokenRequests()).toBe(2);
  });

  // signinRedirect() fetches the IdP's configuration before it leaves the page, so it fails while the
  // IdP is down. react-oidc-context would hide that, and the click would do nothing.
  it('says the login server is unreachable when Log in cannot reach the IdP', async () => {
    const result = renderUseOidcAuth(buildUserManager({ knowsIdpConfig: false }));
    await advanceSeconds(1);

    await act(async () => {
      result.current.login();
    });
    await advanceSeconds(1);

    expect(mockShowNotification).toHaveBeenCalledWith(loginServerUnreachable);
  });

  // signoutRedirect() revokes the tokens before it removes the user, so offline it fails with the user
  // still stored, and react-oidc-context would hide that: the user stayed signed in.
  it('signs out on this device when Log out cannot reach the IdP', async () => {
    storeUser({ expired: false });
    const result = renderUseOidcAuth(buildUserManager({ knowsIdpConfig: false }));
    await advanceSeconds(1);
    expect(result.current.isAuthenticated).toBe(true);

    await act(async () => {
      result.current.logout();
    });
    await advanceSeconds(1);

    expect(result.current.isAuthenticated).toBe(false);
    expect(localStorage.getItem(USER_KEY)).toBeNull();
    expect(mockShowNotification).toHaveBeenCalledWith(expect.objectContaining({ id: 'signed_out_on_this_device' }));
  });

  describe('coming back from an account page of the IdP', () => {
    const isLeftForAccountPage = () => [sessionStorage, localStorage].map(store => store.getItem(ACCOUNT_PAGE_OPENED_KEY) !== null);

    const leaveForAccountPage = async () => {
      storeUser({ expired: false });
      window.history.replaceState({}, '', '/profile/my-profile');
      const { result, unmount } = renderHook(() => useOidcAuth(buildUserManager()), {
        wrapper: ({ children }: { children: ReactNode }) => <AuthProvider userManager={buildUserManager()}>{children}</AuthProvider>,
      });
      await advanceSeconds(1);
      // Only the hash changes: jsdom can't leave the page
      act(() => result.current.openAccountPage?.('#account-page'));
      expect(window.location.hash).toBe('#account-page');
      unmount();
    };

    const loadApp = async (url: string, userManager = buildUserManager()) => {
      window.history.replaceState({}, '', url);
      const signinRedirect = jest.spyOn(userManager, 'signinRedirect').mockReturnValue(new Promise(() => {}));
      const result = renderUseOidcAuth(userManager);
      await advanceSeconds(1);
      return { result, signinRedirect };
    };

    // The state that signinRedirect() stores before it leaves the page
    const startSignin = async (returnTo: string) => {
      const { settings } = buildUserManager();
      const { state } = await new OidcClient({ ...settings, disablePKCE: true }).createSigninRequest({
        request_type: 'si:r',
        state: { returnTo },
      });
      return state.id;
    };

    it('signs in again without a page, holding the app, and drops what the IdP added to the address', async () => {
      await leaveForAccountPage();
      const { result, signinRedirect } = await loadApp('/profile/my-profile?session_state=s&iss=i');

      expect(signinRedirect.mock.calls).toEqual([
        [{ prompt: 'none', redirectMethod: 'replace', state: { returnTo: '/profile/my-profile' } }],
      ]);
      expect(result.current.isLoading).toBe(true);
    });

    it('comes back to the page the user opened, when it is another one', async () => {
      await leaveForAccountPage();
      const { signinRedirect } = await loadApp('/dashboards/abc?tab=2');

      expect(signinRedirect).toHaveBeenCalledWith(expect.objectContaining({ state: { returnTo: '/dashboards/abc?tab=2' } }));
    });

    // A tab opened while the user is still on the account page signs in again too early
    it('still signs in again after another tab has', async () => {
      await leaveForAccountPage();
      localStorage.removeItem(ACCOUNT_PAGE_OPENED_KEY);

      expect((await loadApp('/profile/my-profile')).signinRedirect).toHaveBeenCalledTimes(1);
    });

    it('signs in again in another tab too', async () => {
      await leaveForAccountPage();
      sessionStorage.clear();

      expect((await loadApp('/')).signinRedirect).toHaveBeenCalledTimes(1);
    });

    it('does nothing when nobody opened an account page', async () => {
      storeUser({ expired: false });
      const { result, signinRedirect } = await loadApp('/profile/my-profile');

      expect(signinRedirect).not.toHaveBeenCalled();
      expect(result.current.isLoading).toBe(false);
    });

    it('does nothing when the user has signed out since', async () => {
      await leaveForAccountPage();
      localStorage.removeItem(USER_KEY);
      const { result, signinRedirect } = await loadApp('/');

      expect(signinRedirect).not.toHaveBeenCalled();
      expect(result.current.isLoading).toBe(false);
      expect(isLeftForAccountPage()).toEqual([false, false]);
    });

    it('keeps the user when the IdP cannot be reached, and tries again at the next load', async () => {
      await leaveForAccountPage();
      window.history.replaceState({}, '', '/profile/my-profile');
      const result = renderUseOidcAuth(buildUserManager({ knowsIdpConfig: false }));
      await advanceSeconds(1);

      expect(result.current).toMatchObject({ isLoading: false, isAuthenticated: true });
      expect(isLeftForAccountPage()).toEqual([true, true]);
    });

    it('takes the new user of that sign-in', async () => {
      await leaveForAccountPage();
      const stateId = await startSignin('/profile/my-profile');
      const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
      const claims = { sub: 'user-1', iss: AUTHORITY, aud: CLIENT_ID, exp: 0, iat: 0, auth_time: 2, family_name: 'Changed' };
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Map([['Content-Type', 'application/json']]),
        text: async () =>
          JSON.stringify({
            access_token: 'new-token',
            token_type: 'Bearer',
            expires_in: 300,
            id_token: `${encode({ alg: 'none' })}.${encode(claims)}.x`,
          }),
      });
      const { result, signinRedirect } = await loadApp(`/?code=abc&state=${stateId}`);

      expect(signinRedirect).not.toHaveBeenCalled();
      expect(result.current).toMatchObject({ isLoading: false, isAuthenticated: true });
      expect(result.current.user?.profile?.family_name).toBe('Changed');
      expect(isLeftForAccountPage()).toEqual([false, false]);
    });

    it('signs out when the IdP answers that there is no session, and goes back to the page', async () => {
      await leaveForAccountPage();
      const stateId = await startSignin('/dashboards/abc?tab=2');
      const { result, signinRedirect } = await loadApp(`/?error=login_required&state=${stateId}`);

      expect(signinRedirect).not.toHaveBeenCalled();
      expect(result.current).toMatchObject({ isLoading: false, isAuthenticated: false });
      expect(localStorage.getItem(USER_KEY)).toBeNull();
      expect(localStorage.getItem('token')).toBeNull();
      expect(window.location.pathname + window.location.search).toBe('/dashboards/abc?tab=2');
      expect(isLeftForAccountPage()).toEqual([false, false]);
    });

    // The user still has a session, so they must not be signed out
    it.each(['interaction_required', 'consent_required', 'account_selection_required'])(
      'signs in with a page when the IdP answers %s',
      async error => {
        await leaveForAccountPage();
        const stateId = await startSignin('/profile/my-profile');
        const { result, signinRedirect } = await loadApp(`/?error=${error}&state=${stateId}`);

        // No prompt=none, and nothing left behind, so this happens only once
        expect(signinRedirect.mock.calls).toEqual([[{ redirectMethod: 'replace', state: { returnTo: '/profile/my-profile' } }]]);
        expect(isLeftForAccountPage()).toEqual([false, false]);
        expect(result.current.isLoading).toBe(true);
        expect(localStorage.getItem(USER_KEY)).toContain('valid-token');
      },
    );

    it('asks again at the next load when that sign-in fails without an answer', async () => {
      await leaveForAccountPage();
      const stateId = await startSignin('/profile/my-profile');
      const { result } = await loadApp(`/?code=abc&state=${stateId}`);

      expect(result.current.isLoading).toBe(false);
      expect(localStorage.getItem(USER_KEY)).toContain('valid-token');
      expect(isLeftForAccountPage()).toEqual([true, true]);
    });
  });

  describe('Log in after a failed renew', () => {
    const clickLogin = async ({ userManager, result }: ReturnType<typeof renderWithExpiredUser>) => {
      const signinRedirect = jest.spyOn(userManager, 'signinRedirect').mockResolvedValue(undefined);
      // The renew at expiry fails, so the hook waits for the login server.
      await advanceSeconds(3);
      expect(result.current.isAuthenticated).toBe(false);
      await act(async () => {
        result.current.login();
      });
      await advanceSeconds(1);
      return signinRedirect;
    };

    it('stays on the page and says so when the renew gets no response', async () => {
      expect(await clickLogin(renderWithExpiredUser())).not.toHaveBeenCalled();
      expect(mockShowNotification).toHaveBeenCalledWith(loginServerUnreachable);
    });

    // Every renew would get the same page, and a reload would bring the stored user back.
    it('goes to the login page when the renew gets a server error page', async () => {
      fetchMock.mockResolvedValue(serverErrorPage());

      expect(await clickLogin(renderWithExpiredUser())).toHaveBeenCalledTimes(1);
    });
  });
});
