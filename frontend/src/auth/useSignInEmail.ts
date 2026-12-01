import { useEffect, useState } from 'react';
import { BACKEND_BASE_URL } from 'configuration/api';
import { httpClient } from '../api-client/httpClient';
import { isTokenExpired } from './tokenClaims';

// The Sign-in email (docs/adr/0086): the app sends its id_token to PUT /me, so the backend knows the
// person's email even when the access token carries none.

interface Me {
  email: string | null;
}

const ME_URL = () => `${BACKEND_BASE_URL}/me`;

// Delay before each retry of a PUT /me that failed with a network or server error
export const RECORD_RETRY_DELAYS_MS = [1_000, 3_000];
// Per attempt, since the first one holds the app back
const RECORD_TIMEOUT_MS = 5_000;

const isRefusal = (error: unknown) => {
  const status = (error as { status?: unknown })?.status;
  return typeof status === 'number' && status >= 400 && status < 500;
};

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Records the id_token's email, retrying a network or server error. If the backend refuses the
 * id_token or never answers, the person carries on unrecorded and GET /me gives the answer.
 */
export async function recordSignInEmail(idToken: string): Promise<Me> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await httpClient<Me>({
        url: ME_URL(),
        method: 'PUT',
        body: { id_token: idToken },
        signal: AbortSignal.timeout(RECORD_TIMEOUT_MS),
      });
    } catch (error) {
      if (isRefusal(error) || attempt >= RECORD_RETRY_DELAYS_MS.length) {
        console.warn('Could not record the Sign-in email:', error);
        return getMe();
      }
      await wait(RECORD_RETRY_DELAYS_MS[attempt]!);
    }
  }
}

export async function getMe(): Promise<Me> {
  try {
    return await httpClient<Me>({ url: ME_URL(), method: 'GET' });
  } catch (error) {
    console.warn('Could not ask whether the Subject is an email:', error);
    return { email: null };
  }
}

/**
 * Keeps the backend's Sign-in email in step with the session: PUT /me on each new valid id_token
 * (sign-in, or a renew that brings one), else GET /me. `accessToken` must already be in the token
 * store. `isHoldingApp` is true while the first PUT after page load is in flight, so no request goes
 * out before it. Later PUTs don't hold the app, since that would remount it.
 */
export function useSignInEmail(
  accessToken: string | undefined,
  idToken: string | undefined,
  isRestoringSession: boolean,
): { email: string | null | undefined; isHoldingApp: boolean } {
  const freshIdToken = accessToken && idToken && !isTokenExpired(idToken) ? idToken : undefined;

  // Decide once, after the stored session loads. Setting it during render lets that same render hold.
  const [holdsFirst, setHoldsFirst] = useState<boolean>();
  if (holdsFirst === undefined && !isRestoringSession) setHoldsFirst(!!freshIdToken);
  const [isFirstSettled, setIsFirstSettled] = useState(false);

  const [me, setMe] = useState<Me>();

  // A new access token alone changes nothing on the backend
  const isSignedIn = !!accessToken;
  useEffect(() => {
    if (!isSignedIn) {
      setMe(undefined);
      return;
    }
    let isCurrent = true;
    void (freshIdToken ? recordSignInEmail(freshIdToken) : getMe()).then(result => {
      if (!isCurrent) return;
      setMe(result);
      setIsFirstSettled(true);
    });
    return () => {
      isCurrent = false;
    };
  }, [freshIdToken, isSignedIn]);

  // The render that decides it holds too: setHoldsFirst above takes effect only on the next one
  const holds = holdsFirst ?? (!isRestoringSession && !!freshIdToken);
  return { email: me?.email, isHoldingApp: holds && !isFirstSettled };
}
