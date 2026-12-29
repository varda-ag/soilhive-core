# Keycloak Setup Example

These steps set up a realm and client for SoilHive in Keycloak, either the one in the [production install](production-install.md) or your own.

> The [stack from a clone](docker-compose-from-a-clone.md) imports a ready `soilhive` realm, with demo users, on first boot. The steps below show how it was built.

## 1. Open the admin console
- [Production install](production-install.md#3-set-up-keycloak): through the SSH tunnel, at `http://localhost:8080/auth/admin/`.
- [Stack from a clone](docker-compose-from-a-clone.md#keycloak-admin-console): `http://localhost:8080/admin/`.
- Your own Keycloak: its admin console address.

## 2. Login to Keycloak
Sign in as an admin of the `master` realm: it manages Keycloak but can't log in to the application.

## 3. Create a Realm
1. In the menu select "Manage Realms"
2. Click "Create realm", give it a name (the production install expects `soilhive`) and save
3. Select the newly created realm

## 4. Create a Test User
Check your realm, not `master`, is selected: users of other realms can't log in to the application.
1. In the menu select "Users"
2. Click "Add user", give it a username and click "Create".
3. Select the newly created user, and then click on the "Credentials" tab to give it a password

## 5. Create a Client
1. In the menu select "Clients"
2. Click "Create Client"
3. Select **OpenID Connect** as the client type
4. Set its **Client ID** (the production install expects `soilhive`; note it down, because the backend's `OIDC_CLIENT_ID` uses it)
5. In the **Capability config**, enable "Standard flow"
6. In the **Access settings**, configure:
   - **Valid Redirect URIs**: `<APP_URL>/*`, for example `https://soilhive.example.org/*`
   - **Valid post logout redirect URIs**: `+`
   - **Web origins**: `+`

## 6. Create Client Scope super-admin (or data-admin).
1. In the menu select "Client Scopes"
2. Click "Create client scope"
3. Set its **Name** to "super-admin" (or "data-admin")
4. Set **Type** to "Default"
5. Disable **Display on consent screen**
6. Enable **Include in token scope**
7. Disable **Include in OpenID Provider Metadata**
8. Keep all other settings as defaults and save

## 7. Assign the super-admin (or data-admin) Client Scope to the Client
1. In the menu select "Clients" and search for the newly created client. Select it
2. Click on the "Client scopes" tab and click "Add client scope"
3. Search the newly created scope and add it to this client
4. Make sure the "Assigned Type" is "Default"

## 8. Create the super-admin (or data-admin) Client Roles
1. In the menu select "Clients" and search for the newly created client. Select it
2. Click on the "Roles" tab and click "Create role"
3. Name it "super-admin" (or "data-admin") and save

## 9. Give the super-admin (or data-admin) Role the super-admin (or data-admin) Scope
1. In the menu select "Client Scopes" and search for the newly created scope. Select it
2. Click on the "Scope" tab
3. Click on the "Assign role" button and select "Client Roles"
4. Search for the super-admin (or data-admin) role and assign it

## 10. Give a user the super-admin role
This is the last step that really makes a user a super-admin (or a data-admin)
1. In the menu select "Users" and search for the user that needs to be super-admin (or data-admin) and select it
2. Select the "Role mapping" tab
3. Click on the "Assign role", "Client Roles"
4. Search for the super-admin (or data-admin) and assign it

## 11. Configure Application Environment Variables
The [production install](production-install.md) already sets these. Otherwise, set them in the backend of your application:

```bash
OIDC_AUTHORITY=<KEYCLOAK_URL>/realms/<your-realm-name>
OIDC_JWKS_URL=<KEYCLOAK_URL>/realms/<your-realm-name>/protocol/openid-connect/certs
OIDC_CLIENT_ID=<your-client-id>
OIDC_REDIRECT_URI=<APP_URL>
OIDC_POST_LOGOUT_REDIRECT_URI=<APP_URL>
OIDC_SILENT_REDIRECT_URI=<APP_URL>
OIDC_SCOPE=openid
```

`<KEYCLOAK_URL>` is Keycloak's address as the browser reaches it, for example `http://localhost:8080`, or `https://soilhive.example.org/auth` when Keycloak is served under `/auth`. `OIDC_JWKS_URL` is fetched by the backend itself, so it may use an internal address instead, such as `http://keycloak:8080` inside Docker.

If the frontend is served under a path (`APP_BASE_PATH`, e.g. `/app`), add it to the three redirect URIs: `<APP_URL>/app`. Outside that path the app answers 404. The **Valid Redirect URIs** pattern `<APP_URL>/*` from step 5 already covers it.

Optional, and left off on SoilHive's own deployments for now: to have tokens issued to other clients of the realm refused, give access tokens an audience, then set `OIDC_AUDIENCE=<your-client-id>`. Open the client, then "Client scopes", the `<your-client-id>-dedicated` scope, "Add mapper", "By configuration", **Audience**: set "Included Client Audience" to your client, and turn on "Add to access token". Clients of Machine callers that call this API need the same mapper. Without the mapper, Keycloak doesn't put your client in `aud`, so set `OIDC_AUDIENCE` only after a real access token shows it, or every sign-in is refused. See [Authentication](authentication.md#issuer-and-audience).

## 12. Test Authentication
Open the admin page while logged out and click **Log in**. You should be redirected to Keycloak, and back to the admin page after logging in.

## 13. Set an Expiry for Login Events
Keycloak can save an event for every login, logout and failed login. Each one holds personal data: the user's ID, IP address and often the email they typed. Without an expiry Keycloak keeps them forever, even after the user is deleted.

Keycloak doesn't save login events unless you turn it on. If you do, set an expiry too:
1. In the menu select "Realm settings", then the "Events" tab and "User events settings"
2. Turn on **Save events**: the **Expiration** field appears
3. Set **Expiration**, for example to 30 days, and save

The realm of the [stack from a clone](docker-compose-from-a-clone.md) doesn't save login events, and has a 30-day expiry in case you turn them on. A realm is only imported on first boot, so set the expiry by hand on one you already have.

## 14. Link to Keycloak's Account Pages
Optional. My profile can link to the Keycloak pages where people edit their personal data, change their password or delete their sign-in account. Set these on the **frontend**:

| Variable | `<ACTION>` |
|---|---|
| `IDP_LINK_EDIT_PERSONAL_DATA` | `UPDATE_PROFILE` |
| `IDP_LINK_CHANGE_PASSWORD` | `UPDATE_PASSWORD` |
| `IDP_LINK_DELETE_ACCOUNT` | `delete_account` |

```
<KEYCLOAK_URL>/realms/<your-realm-name>/protocol/openid-connect/auth?client_id=<your-client-id>&response_type=none&scope=openid&redirect_uri=<APP_URL>/profile/my-profile&kc_action=<ACTION>
```

- Keep `response_type=none`, and add no `state`: the app would take the answer for a sign-in of its own.
- If the app is served under a path, include it: `<APP_URL>/app/profile/my-profile`.
- Each action must be on, under "Authentication", "Required actions". Otherwise the link only brings the person back.
- To let everyone delete their account, turn on "Delete Account" there, and add the `delete-account` role of the `account` client under "Realm settings", "User registration", "Default roles".
- Deleting the sign-in account leaves the data SoilHive holds, although Keycloak's page says "Erasing all your data". Change that text under "Realm settings", "Localization", key `errasingData`.
- Access is granted by email. If people can edit theirs, turn on "Verify email" under "Realm settings", "Login".

## Important: HTTP/HTTPS Considerations
Keycloak and the application must use the same protocol, or redirects fail: both HTTP (as in the [stack from a clone](docker-compose-from-a-clone.md)), or both HTTPS (as in the [production install](production-install.md), which serves both from one hostname).
