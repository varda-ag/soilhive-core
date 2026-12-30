import { type User } from './Token';
import { type SigninPageState } from './signinPageState';

export type AuthContext = {
  isAuthenticated: boolean;
  isLoading: boolean;
  error?: unknown;
  user?: User | null;
  /**
   * Starts a sign-in. Under OIDC the identity provider sends the user back to the current page, which
   * reloads the app: `pageState` comes back with them through `useRestoredPageState`. Password mode signs
   * in on the page, so it ignores it. Under OIDC, while the login server was unreachable after the token
   * expired, it tries a silent renew first and stays on the page only if that still gets no answer at all.
   */
  login: (pageState?: SigninPageState) => void;
  /**
   * Starts a sign-up, the same way as `login`. Under OIDC it asks the identity provider for its
   * registration screen (`prompt=create`); the provider must allow registration. Other modes have
   * no sign-up, so it does what `login` does.
   */
  signup: (pageState?: SigninPageState) => void;
  /**
   * Signs out. Under OIDC it also ends the session at the identity provider. When the identity provider
   * cannot be reached, it signs out on this device only, and the next `login` asks for the password again.
   */
  logout: () => void;
  /**
   * Leaves for `url`, a page of the identity provider where the user changes or deletes their Sign-in
   * account. When they come back, the app signs in again to have their new data. Only under OIDC.
   */
  openAccountPage?: (url: string) => void;
  authMode: string;
  /**
   * Whether this deployment can identify individual users by email address, and therefore whether
   * a grant to an email reaches anyone at all. True only under OIDC when the backend says the
   * signed-in person's Subject is an email (GET/PUT /me, ADR 0086).
   */
  isEmailBasedAuth: boolean;
};
