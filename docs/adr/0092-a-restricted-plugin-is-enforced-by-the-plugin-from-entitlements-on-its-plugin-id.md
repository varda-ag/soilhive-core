# A Restricted Plugin is enforced by the Plugin, from Entitlements on its pluginId

**Status:** Accepted (SP-6156)

A deployment needs to limit some Plugins to a list of people. The `enableACL` and `acl` fields on a Plugin Connection were never enforced, and they live in the `theme` config, which everyone can read, so a list of emails there would be public. A Plugin can now be **Restricted**: only the Subjects holding `read` on it may use it. The grants are Entitlements in a new `plugins` scope keyed by pluginId (the scope split of ADR 0032), so they follow the Plugin's pluginId and outlive its connection. Only a Privileged caller restricts a Plugin, opens it again or edits its list, through `GET`/`PUT /plugins/{pluginId}/entitlements`. The list takes emails only, stored as @-Subjects (ADR 0085), and refuses `everyone`. `enableACL` and `acl` leave the `Plugin` type, with no migration, since they were never used.

- **The Plugin enforces it.** The host shows the menu entry and page as for any Plugin. The Plugin asks `GET /plugins/{pluginId}/access`, through a Plugin Context hook, and gets `{ allowed, restricted }`. Signed-out callers get an answer too, and a Plugin token may ask only about its own Plugin. The core reads the list in one other place: it refuses to issue a Plugin token to a caller the Plugin does not admit, so a Plugin Backend is safe even if it forgets to check.
- **No Privileged bypass.** A Plugin token is not a Privileged caller unless the deployment lists its Plugin, so with a bypass an admin would get through the Plugin's frontend and be refused by its backend. Without one, both give an admin the same answer. An admin who is not on the list adds themselves.
- **It fails closed.** Restricted is stored as its own state, next to the grants. A Restricted Plugin with an empty list admits nobody, so removing the last person, by hand or by an account deletion, never opens it. Opening it removes every grant on it, so no emails are kept that grant nothing.
- **Login required.** While a Plugin is Restricted, the Plugins page saves its connection's `mustBeLoggedIn` on and locks the switch. This only spares the Plugin from handling anonymous visitors, since the access route refuses them anyway. A Plugin's own `requiresAuth` shows the switch on and locked, but is never saved (ADR 0056).
- **Only Plugins that say they check.** A Plugin declares `checksAccess: true` in its Remote Plugin. The Plugins page offers Restricted only for those, never for a new-tab Plugin (its page is outside the host), and only where the Plugin has loaded, so its pluginId is known. Otherwise it shows why the option is unavailable. The backend does not know Plugin types, so only the page enforces this rule.

## Considered options

- **Keep the list on the Plugin Connection.** It would publish the emails to every visitor, signed-out ones included.
- **The host hides or gates the Plugin**, like Login required. Frontend only, so a Plugin Backend gets no answer, and the Plugin can't choose what to show to a refused user.
- **An empty list means open, with no stored Restricted state.** Simpler, but an account deletion can open a Plugin that no admin chose to open.
- **Privileged callers bypass the list.** The Plugin's frontend and backend would then disagree for admins.
- **Also refuse the Plugin's config items to people not on the list.** That would add a second access check to every config route, while config items already have their own Entitlements.
- **Offer Restricted for every Plugin.** On a Plugin that doesn't check, the switch would change only its backend calls, while its page stays open to everyone.
