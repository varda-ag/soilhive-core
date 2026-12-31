# Authentication

Three authentication options are provided:

1. `none`: authentication is disabled
2. `password`: `super-admin` and `data-admin` roles are linked to passwords stored in environment variables
3. `oidc`: environment variables are pointing to an external OIDC Identity Provider

## `none`
Platform is in read-only mode. All token protected endpoints are not reachable.

## `password`
Basic support for `super-admin` and `data-admin` roles with hardcoded passwords.
No user support is provided.

Tokens are signed with ES256, and `GET /.well-known/jwks.json` publishes the public key, so a gateway can verify them (e.g. an Envoy Gateway `SecurityPolicy` JWT provider with `issuer: soilhive-core` and `remoteJWKS` pointed at that URL):

- The key is derived from `SELF_SIGNING_SECRET`. Rotating the secret rotates the key and signs everyone out.
- In other modes the endpoint returns 404.
- See `docs/adr/0060-password-grant-tokens-are-es256-with-a-key-derived-from-the-signing-secret.md`.

## `oidc`
An external identity provider (IDP) will be used to generate tokens and define users and roles.
Frontend will receive the login configuration from this backend.

## Plugin tokens

In every mode with sign-in, the core also issues **Plugin tokens**: short-lived ES256 tokens for one plugin and one signed-in user, which the host sends to that plugin's own backend instead of the user's token (`docs/adr/0065`).

- The host gets one with `POST /plugins/{pluginId}/token`, sending the user's token. It carries `iss` = `CORE_PUBLIC_URL`, `aud` = `plugin:{pluginId}`, `sub` = the user's Subject, a `jti`, and expires within 5 minutes and never after the user's token.
- `GET /.well-known/plugin-jwks.json` publishes the key that verifies them, in every auth mode. It never lists a key that verifies user tokens, so a Plugin Backend that trusts it can never accept a user's token.
- The key is derived from `PLUGIN_TOKEN_SECRET`, not `SELF_SIGNING_SECRET`. Leave it or `CORE_PUBLIC_URL` unset and no Plugin token is minted. See [environment configuration](backend/environment-configuration.md#plugin-tokens).
- The core accepts a Plugin token too, from any plugin, but only for `GET` and never with admin rights unless the plugin is listed in `PLUGIN_TOKEN_ADMIN_PLUGINS`. A few reads refuse it (`x-plugin-token-denied` in the API spec), and external entitlements (`ENTITLEMENTS_ENDPOINT`) never see it.

**Gateway.** A gateway that verifies tokens in front of the core (an Envoy Gateway `SecurityPolicy`, for example) refuses Plugin tokens unless it trusts them too. Add a JWT provider with `issuer` set to `CORE_PUBLIC_URL` and `remoteJWKS` pointed at `/.well-known/plugin-jwks.json`, scoped to the core's route only and without `claimToHeaders`: otherwise every service behind the gateway would take a Plugin token as an identity. Until then, Plugin Backends can reach the core at an address behind the gateway (their `SOILHIVE_CORE_INTERNAL_URL`).

## Token scopes
Platform supports two built-in scopes:

1. `super-admin`
2. `data-admin`

Endpoints may require a specific scope to return a successful response.

## Setup

### Password-Based Authentication
Set the following backend environment variables to enable password authentication:

- `SUPER_ADMIN_PASSWORD_HASH`: bcrypt hash of password required to access the admin section
- `DATA_ADMIN_PASSWORD_HASH`: bcrypt hash of password required to manage data
- `SELF_SIGNING_SECRET`: secret used to sign authentication tokens. Use a long random string: the published token key is derived from it, so a guessable secret can be brute-forced offline

### OIDC Authentication
Set the following backend environment variables to enable OIDC authentication (see below for an exampe on how to setup an oidc provider):

- `OIDC_AUTHORITY`: Identity provider URL (e.g., `https://<BASE_KEYCLOAK_URL>/realms/<realm>` for Keycloak)
- `OIDC_CLIENT_ID`: Client name as configured in your identity provider
- `OIDC_REDIRECT_URI`: URL the identity provider redirects to after login, typically the app main page (e.g., `http://<BASE_APP_URL>`). The app then returns the user to the page they logged in from
- `OIDC_POST_LOGOUT_REDIRECT_URI`: URL to redirect after logout (typically the app main page)
- `OIDC_SILENT_REDIRECT_URI`: URL to redirect after token refresh (typically the app main page)
- `OIDC_SCOPE`: Set to `openid email`, so the id_token carries the person's email (see [Sign-in email](#sign-in-email)). Keycloak adds `email` on its own, so `openid` is enough there
- `OIDC_ISSUER` (optional): other `iss` values the identity provider's access tokens may carry, besides `OIDC_AUTHORITY`. A comma-separated list, for a provider reached under several hostnames, for example an in-cluster address that Machine callers get their tokens from. Every token's `iss` must be `OIDC_AUTHORITY` or one of these, with or without a trailing slash; `OIDC_AUTHORITY` stays accepted, so listing another issuer never refuses the browser's tokens
- `OIDC_AUDIENCE` (optional, leave it unset for now): the `aud` values an access token for this API may carry, comma-separated. Without it, a token the identity provider issued to any client of the realm is accepted, and the backend logs a warning at startup. The SoilHive realm adds no `aud` to its access tokens yet, so setting it would refuse every sign-in. To turn it on later, first add an *Audience* mapper to the client in Keycloak (see [Keycloak setup](keycloak-setup.md)) and to the clients of Machine callers, then check that a real token carries the audience

If the frontend is served under a path (`APP_BASE_PATH`, see [ADR 0084](adr/0084-the-app-is-served-under-a-base-path-set-at-container-start.md)), the three redirect URIs must include it, e.g. `http://<BASE_APP_URL>/app`. Outside that path the app answers 404, so the identity provider would send users to a page that isn't there.

Users must belong to the realm `OIDC_AUTHORITY` points to, and need the `super-admin` (or `data-admin`) role to access the application as admin.

- [Keycloak setup](keycloak-setup.md): Example setup for Keycloak IDP and OIDC authentication

### Issuer and audience

Every token is checked for its issuer, `iss` (`docs/adr/0064`):

| Token | `iss` must be | `aud` |
| --- | --- | --- |
| Password-grant and internal-request tokens | `soilhive-core` | Not checked: their keys sign nothing else |
| Identity provider tokens | `OIDC_AUTHORITY`, or one of `OIDC_ISSUER` | One of `OIDC_AUDIENCE`, once it is set |

If neither `OIDC_ISSUER` nor `OIDC_AUTHORITY` is set, every identity provider token is refused rather than accepted unchecked. Before turning the audience check on, decode a real access token from each kind of caller (browser sign-in and each Machine caller) and check its `iss` and `aud`.

### Authentication Priority
- If both password and OIDC variables are set, **OIDC takes precedence**
- If no variables are set or only partially configured, **no authentication will be enabled**

## Token claims

Beyond signature and scope validation, the platform reads three claims off the **access token** to
decide what identity a caller acts under (its *Subject*), and `iat` for
[deleting personal data](#deleting-personal-data). The Subject is what entitlements are
granted to and what every `created_by` record holds, so an identity provider that does not emit
these claims will authenticate callers correctly and still fail to authorise them as intended.

| Claim | Read for | If absent |
| --- | --- | --- |
| `email` | The Subject of a person | Optional: the person's [Sign-in email](#sign-in-email) is used instead. |
| `gty` | Recognising a machine caller — a token obtained through the `client_credentials` grant | The caller is treated as a person, so a machine keys on `sub` instead of `client_id`. Entitlements must then be granted to that `sub`. |
| `client_id` | The Subject of a machine caller | The machine keys on its `sub`. |

Notes:

- To put `email` in the access token too, Keycloak needs a *User Property* mapper for `email` on
  the client with **Add to access token** on. Other providers have their own setting.
- `gty` is not a standard JWT access-token claim. Keycloak and Auth0 emit it; many providers do
  not. Only the exact value `client_credentials` is recognised.
- A machine caller's `email`, if its service-account record has one, is deliberately ignored — its
  identity is the client, so that an edit to the service account in the identity provider cannot
  move the machine's entitlements.
- A blank `email` counts as absent. Some providers send an empty string, and every person would
  otherwise share one Subject.
- `email_verified` is not consulted anywhere, in either token. The identity provider is trusted to
  issue truthful emails; see `docs/adr/0022-identity-is-the-subject-not-the-token-sub.md`.
  Notification Emails about a person's own requests go to that email too. If the provider lets
  people change theirs without checking it, the names of the datasets they asked for and the
  admin's message can reach someone else's mailbox.
- Redeeming an Invite and making an Access Request need a person whose Subject is their email, so
  that what they grant is keyed by that email. A machine caller can't use either flow. See
  `docs/adr/0081-invites-and-access-requests-need-a-subject-that-is-an-email.md`.

### Sign-in email

A person's Subject is the access token's `email`, else their Sign-in email, else their `sub`
(`docs/adr/0086`). After sign-in, and after a renew that brings a new id_token, the app sends its
id_token to `PUT /me`, which stores the email in it against the person's `sub`. The access token
then needs no `email`, but the id_token does:

- The id_token must carry `email` (`OIDC_SCOPE` above), its `aud` must be `OIDC_CLIENT_ID`, and its
  `iss` is checked as an access token's is.
- If it carries none, the person's Subject is their `sub`: grants to emails never match them, and
  Invites, Access Requests and `/me/preferences` answer 403 Forbidden with `email_required`. The
  admin console warns on the dataset settings page.
- A person who calls the API without ever signing in to the app (a script holding their token)
  acts under their `sub`, unless the access token carries `email`.
- A person whose email changes in the identity provider gets the new one as their Subject at their
  next sign-in. Entitlements granted to the old email stop matching. Grant again under the new one.
- On a deployment that ran without the `email` claim before Sign-in emails existed, each person's
  Subject changes from their `sub` to their email at their next sign-in, with the same effect.

**Removing `email` from access tokens.** While the access token carries `email`, the claim wins.
`PUT /me` logs the warning `The access token email differs from the Sign-in email` for a person
whose Subject would change. It doesn't say who, since an email or a `sub` must not end up in the
logs. The app calls `PUT /me` at sign-in, after a renew that brings a new id_token and on page load,
so one person can cause many warnings: their number is not a number of people. Check the logs for
the warning before removing the claim. If it's there, at least one person's Subject would change:
compare the email that the identity provider puts in access tokens with the one in id_tokens.

### Deleting personal data

`DELETE /me` deletes what the platform holds about the caller. In their filters, and in records that
other people rely on, it replaces the caller's name with `deleted-user` (`docs/adr/0097`). It works in
`oidc` mode only, and doesn't touch the person's account at the identity provider.

- The access token must have been issued at most 5 minutes ago, so it needs the standard `iat`
  claim. An older token gets a 403 Forbidden with `recent_login_required`, and one without `iat`
  a 403 with `auth_time_missing`.
- A silent renew gives a token with a new `iat`, so a recent `iat` doesn't prove that the person has
  just typed their password. The app must send them to sign in again first.
- Super-admins and machine callers get a 403 Forbidden.
