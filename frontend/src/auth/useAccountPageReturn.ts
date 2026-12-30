import { useEffect, useState } from 'react';
import { ErrorResponse, type User, type UserManager } from 'oidc-client-ts';
import { getCurrentPath, getReturnTo, hasCallbackParams, type SigninState } from './signinReturnTo';

// Set when the user leaves for a page of the identity provider where they change or delete their Sign-in
// account (SP-6243), to the path they left. The stored user is out of date from then on, and a renew does
// not fix it: the provider may have asked for the password again, and oidc-client-ts refuses a renewed
// user whose `auth_time` differs. So the next load of the app signs in again.
export const ACCOUNT_PAGE_OPENED_KEY = 'auth.accountPageOpened';

// In both stores: a deleted user may open the app in another tab, and a tab opened while the user is still
// on the provider's page signs in again too early, which must not stop this one from doing so.
const stores = () => [sessionStorage, localStorage];
const getPathLeft = () => stores().reduce<string | null>((path, store) => path ?? store.getItem(ACCOUNT_PAGE_OPENED_KEY), null);
const forgetAccountPage = () => stores().forEach(store => store.removeItem(ACCOUNT_PAGE_OPENED_KEY));

/** Leaves for `url`, a page of the identity provider where the user changes their Sign-in account. */
export function openAccountPage(url: string): void {
  stores().forEach(store => store.setItem(ACCOUNT_PAGE_OPENED_KEY, getCurrentPath()));
  window.location.assign(url);
}

// Answers to `prompt=none` that don't mean there is no session: the provider only has to show a page first,
// e.g. to ask for consent (OpenID Connect Core, 3.1.2.6)
const PAGE_NEEDED_ERRORS = ['interaction_required', 'consent_required', 'account_selection_required'];

// The provider may have added params of its own to the page the user left
const getReturnPath = () => {
  const pathLeft = getPathLeft();
  return pathLeft && pathLeft.split(/[?#]/)[0] === window.location.pathname ? pathLeft : getCurrentPath();
};

interface Session {
  userManager: UserManager;
  user: User | null | undefined;
  // As react-oidc-context gives it: `innerError` is what the UserManager threw
  error: { innerError?: unknown } | undefined;
  isRestoringSession: boolean;
  signOutHere: () => Promise<void>;
}

/**
 * On the first load after `openAccountPage`, signs in again without showing any page (`prompt=none`,
 * standard OIDC), so the app has the user's new data. If the provider must show one, signs in with it. If
 * it answers that there is no session, e.g. as the account was deleted, signs out on this device. Returns
 * true while the app must wait for it.
 */
export function useAccountPageReturn({ userManager, user, error, isRestoringSession, signOutHere }: Session): boolean {
  const [isPending, setIsPending] = useState(() => getPathLeft() !== null);
  // This load is itself the answer to a sign-in, so it never starts another one
  const [isCallback] = useState(hasCallbackParams);

  useEffect(() => {
    if (!isPending || isRestoringSession) return;

    const signInAgain = async (returnTo: string, prompt?: 'none') => {
      try {
        await userManager.signinRedirect({
          ...(prompt && { prompt }),
          redirectMethod: 'replace',
          state: { returnTo } satisfies SigninState,
        });
      } catch (redirectError) {
        // Keeps the user, and the next load tries again
        console.warn('Could not sign in again after an account page:', redirectError);
      }
    };

    const takeAnswer = async () => {
      const answer = error?.innerError;
      // No answer about the session (e.g. a network error), so the next load asks again
      if (error && !(answer instanceof ErrorResponse)) return;
      forgetAccountPage();
      if (!(answer instanceof ErrorResponse)) return;
      const returnTo = getReturnTo(answer.state) ?? getCurrentPath();
      if (PAGE_NEEDED_ERRORS.includes(answer.error ?? '')) return signInAgain(returnTo);
      window.history.replaceState({}, document.title, returnTo);
      await signOutHere();
    };

    const settle = async () => {
      if (isCallback) await takeAnswer();
      else if (user) await signInAgain(getReturnPath(), 'none');
      else forgetAccountPage();
      setIsPending(false);
    };
    void settle();
  }, [isPending, isRestoringSession, isCallback, userManager, user, error, signOutHere]);

  // The browser may bring back the page the user left as it was, without loading it
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted && getPathLeft() !== null) window.location.reload();
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  return isPending;
}
