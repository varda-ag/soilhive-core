import { act, renderHook, waitFor } from '@testing-library/react';
import { httpClient } from '../../src/api-client/httpClient';
import { RECORD_RETRY_DELAYS_MS, useSignInEmail } from '../../src/auth/useSignInEmail';

jest.mock('../../src/api-client/httpClient', () => ({ httpClient: jest.fn() }));
const mockHttpClient = httpClient as jest.Mock;

// An unsigned JWT: isTokenExpired reads only its payload
const makeToken = (payload: Record<string, unknown>) => `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
const freshIdToken = (sub = 'jane-sub') => makeToken({ sub, exp: Math.floor(Date.now() / 1000) + 300 });
const expiredIdToken = makeToken({ sub: 'jane-sub', exp: Math.floor(Date.now() / 1000) - 60 });

const isPut = (config: { method?: string }) => config.method === 'PUT';
const puts = () => mockHttpClient.mock.calls.filter(([config]) => isPut(config));
const gets = () => mockHttpClient.mock.calls.filter(([config]) => !isPut(config));

type Props = { accessToken?: string; idToken?: string; isRestoringSession?: boolean };
const renderSignInEmail = (initialProps: Props) =>
  renderHook(({ accessToken, idToken, isRestoringSession = false }: Props) => useSignInEmail(accessToken, idToken, isRestoringSession), {
    initialProps,
  });

beforeEach(() => {
  mockHttpClient.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('useSignInEmail', () => {
  it('sends a fresh id_token to PUT /me and gives back the email', async () => {
    mockHttpClient.mockResolvedValue({ email: 'jane@example.com' });
    const idToken = freshIdToken();
    const { result } = renderSignInEmail({ accessToken: 'access-token', idToken });

    await waitFor(() => expect(result.current.email).toBe('jane@example.com'));
    expect(mockHttpClient).toHaveBeenCalledTimes(1);
    expect(mockHttpClient).toHaveBeenCalledWith(
      expect.objectContaining({ url: expect.stringMatching(/\/me$/), method: 'PUT', body: { id_token: idToken } }),
    );
  });

  it('holds the app until the first PUT /me answers, for a session found with a fresh id_token', async () => {
    let answer: (me: { email: string }) => void = () => {};
    mockHttpClient.mockReturnValue(new Promise(resolve => (answer = resolve)));
    const { result } = renderSignInEmail({ accessToken: 'access-token', idToken: freshIdToken() });

    expect(result.current.isHoldingApp).toBe(true);
    await act(async () => answer({ email: 'jane@example.com' }));
    expect(result.current).toEqual({ email: 'jane@example.com', isHoldingApp: false });
  });

  it('decides whether to hold only once the stored session is read', async () => {
    mockHttpClient.mockResolvedValue({ email: 'jane@example.com' });
    const { result, rerender } = renderSignInEmail({ isRestoringSession: true });
    expect(result.current.isHoldingApp).toBe(false);

    rerender({ accessToken: 'access-token', idToken: freshIdToken() });
    expect(result.current.isHoldingApp).toBe(true);
    await waitFor(() => expect(result.current.isHoldingApp).toBe(false));
  });

  it('asks GET /me, without holding the app, when the id_token has expired', async () => {
    mockHttpClient.mockResolvedValue({ email: 'jane@example.com' });
    const { result } = renderSignInEmail({ accessToken: 'access-token', idToken: expiredIdToken });

    expect(result.current.isHoldingApp).toBe(false);
    await waitFor(() => expect(result.current.email).toBe('jane@example.com'));
    expect(puts()).toHaveLength(0);
    expect(gets()).toHaveLength(1);
  });

  it('sends a later id_token without holding the app, and nothing for a renewed access token alone', async () => {
    mockHttpClient.mockResolvedValue({ email: 'jane@example.com' });
    const { result, rerender } = renderSignInEmail({ accessToken: 'access-token', idToken: expiredIdToken });
    await waitFor(() => expect(gets()).toHaveLength(1));

    const renewedIdToken = freshIdToken();
    rerender({ accessToken: 'renewed-token', idToken: renewedIdToken });
    expect(result.current.isHoldingApp).toBe(false);
    await waitFor(() => expect(puts()).toHaveLength(1));

    rerender({ accessToken: 'renewed-again', idToken: renewedIdToken });
    await act(async () => {});
    expect(mockHttpClient).toHaveBeenCalledTimes(2);
  });

  it('asks GET /me when the backend refuses the id_token', async () => {
    mockHttpClient.mockImplementation(async config => {
      if (isPut(config)) throw { status: 400, message: 'Invalid id_token: jwt expired' };
      return { email: 'claim@example.com' };
    });
    const { result } = renderSignInEmail({ accessToken: 'access-token', idToken: freshIdToken() });

    await waitFor(() => expect(result.current).toEqual({ email: 'claim@example.com', isHoldingApp: false }));
    expect(puts()).toHaveLength(1);
  });

  it('retries a server error, then gives up and asks GET /me', async () => {
    jest.useFakeTimers();
    mockHttpClient.mockImplementation(async config => {
      if (isPut(config)) throw { status: 503, message: 'Service Unavailable' };
      return { email: null };
    });
    const { result } = renderSignInEmail({ accessToken: 'access-token', idToken: freshIdToken() });

    for (const delay of RECORD_RETRY_DELAYS_MS) {
      await act(async () => jest.advanceTimersByTimeAsync(delay));
    }
    await act(async () => {});
    expect(puts()).toHaveLength(RECORD_RETRY_DELAYS_MS.length + 1);
    expect(gets()).toHaveLength(1);
    expect(result.current).toEqual({ email: null, isHoldingApp: false });
  });

  it('asks nothing while signed out, and forgets the email on sign-out', async () => {
    mockHttpClient.mockResolvedValue({ email: 'jane@example.com' });
    const { result, rerender } = renderSignInEmail({});
    await act(async () => {});
    expect(mockHttpClient).not.toHaveBeenCalled();
    expect(result.current.email).toBeUndefined();

    rerender({ accessToken: 'access-token', idToken: expiredIdToken });
    await waitFor(() => expect(result.current.email).toBe('jane@example.com'));
    rerender({});
    await waitFor(() => expect(result.current.email).toBeUndefined());
  });
});
