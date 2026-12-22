# A person without an email claim acts under their Sign-in email

**Status:** Accepted (SP-6056)

The identity provider had to put `email` in the access token: without it a person's Subject was their `sub`, and every grant typed as an email matched nobody. The app now records each person's **Sign-in email** when they sign in, so the claim is no longer needed. A person's Subject is the access token's `email`, else their Sign-in email, else their `sub` (`getSubject`). It is still an email, so every stored row stays valid, and `requireEmailSubject` (ADR 0081) takes the same email.

- The frontend sends its id_token to `PUT /me` after sign-in, after a renew that brings a new id_token, and on page load while the stored one is still valid, before any other request. The backend checks it with the identity provider's keys (issuer, `aud` = `OIDC_CLIENT_ID`, not expired, `sub` equal to the access token's) and stores `sub` → email in `sign_in_emails`, normalized as in ADR 0085, or no email when the id_token has none. Only a person's IdP token may call it.
- `GET /me` and `PUT /me` answer `{ email }`, the email the caller's Subject is. The frontend reads it there instead of decoding the access token.
- The token check reads the row only for a person's IdP token without `email`: one primary-key query per request, no cache. Plugin tokens, jobs, Machine callers and password mode are untouched.
- A `sub` with no row acts under the `sub`, as before.
- A different email at sign-in replaces the old one, and nothing held under the old email moves. Email is not unique: two `sub`s with one email share that Subject, as the claim already made them.
- Rows stay until Account Deletion.
- `PUT /me` logs a warning when the access token's `email` differs from the email it stored.

## Considered options

- **Ask userinfo at sign-in**: rejected. Microsoft Entra ID refuses a token issued for this API there, and sign-in would depend on a second call to the identity provider.
- **Make the `sub` the Subject**: rejected for now. Access would survive an email change (ADR 0022's long-term answer), but every stored Subject would need rewriting, which can't be done for people who never signed in, and grants typed as emails would need a held form.
- **Sign-in email before the claim**: rejected. A query on every request from day one, and a wrong row would show while the claim could still have covered it.
- **Refuse a person with no row**: rejected. Machine callers on identity providers that send no `gty` have no id_token, so they could never get a row.
- **Move what the old email holds when it changes**: rejected. `email_verified` isn't checked (ADR 0022), so someone who set their email to another person's and back would take that person's grants with them.
- **Accept an expired id_token**: rejected. It would need ordering by `iat` so an old id_token can't bring back an old email, and a full sign-in always brings a fresh one.
- **Cache the lookup**: rejected for now. A cached miss would pin a person to their `sub` after they sign in; a cached hit would hide an email change or a deletion.
- **Move `data_filters` rows from before SP-6055 onto the email**: rejected. They stay on the raw `sub`.
- **Expire rows not refreshed for months**: rejected. The same email sits in every row the person touched, and a person on a long session could flip to their `sub`.

## Consequences

- The `email` claim is optional. `OIDC_SCOPE` must include `email` where the identity provider doesn't add it by default (Keycloak does), so the id_token carries it.
- Where access tokens carry no `email`, a person who calls the API without ever signing in to the app (a script holding their token) acts under their `sub`, apart from their records made in the app.
- Changing a person's email in the identity provider still removes their access until an admin grants it again.
- Account Deletion must delete the row, and finds the person's `sub` there. `data_filters.owner` still holds raw `sub`s from before SP-6055.
- Before removing the claim from a deployment, check the logs for the warning above: if it's there, at least one person's Subject would change. It doesn't name the person, and it repeats on each `PUT /me`, so the number of warnings is not a number of people.
