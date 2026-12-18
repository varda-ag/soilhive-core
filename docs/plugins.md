# Plugins

A plugin adds features to SoilHive without changing SoilHive itself. It is a small frontend app, built and hosted on its own, that SoilHive loads into the visitor's browser through [Module Federation](https://module-federation.io/). SoilHive stores only the plugin's address, so connecting one needs no rebuild or restart.

## What a plugin can add

- **A page**, with its own menu entry and path (type `single-page`).
- **A menu link** that opens another site in a new tab (type `new-tab`).
- **Content in the map's Area Information card**, alongside its page.

A plugin page gets a `context` from SoilHive with the theme, soil data and coverage, the selected area, the signed-in user, the plugin's own saved settings, and a client for the plugin's own backend. It can also use SoilHive's UI components and map, which the plugin tool copies into the plugin.

## From code to SoilHive

1. **Create the plugin.** In a `soilhive-core` checkout, run `pnpm soilhive-plugin <path-to-new-plugin>`, adding `--with-map` to use the map. This sets up a working plugin project. Run the same command again later to get SoilHive's latest components.
2. **Describe it.** The plugin's main module exports a `pluginId` no other plugin uses (letters, digits, `.`, `_` and `-`, starting with a letter or digit, at most 128 characters), a `name` and a `type`, and for a page a `route` and a `Page`. It exports `requiresAuth = true` if it only works for signed-in users, and `checksAccess = true` if it checks who may use it (see [Restricting a plugin](#restricting-a-plugin)).
3. **Host it.** Build the plugin and serve its files, `mf-manifest.json` included, at an address visitors' browsers can reach. While developing, `pnpm dev` serves it at `http://localhost:3333/mf-manifest.json`.
4. **Connect it.** In the Admin console, open **Plugins**, click **Add plugin** and enter the address of the plugin's `mf-manifest.json`.
5. **Use it.** Visitors see the plugin the next time they load SoilHive.

A plugin with its own backend calls it from the browser with a short-lived token for the signed-in user. SoilHive mints these tokens only once Plugin tokens are set up: see [environment configuration](backend/environment-configuration.md#plugin-tokens).

## Connecting a plugin

Each row on the **Plugins** page is a plugin's address, its type, two switches and its access:

- **Enabled**: whether SoilHive loads the plugin.
- **Login required**: only signed-in users can open it. A plugin that needs login itself always requires it, and so does a restricted one.
- **Access**: **Open**, or **Restricted** with the number of people on its list. **Manage access** opens the plugin's access page.

SoilHive turns a plugin on, whether you add it enabled or switch it on later, only if it loads from that address there and then, in your browser, with every required export and a `pluginId` no other enabled plugin uses. So start the plugin first. If it doesn't load, the page says why. A plugin added turned off is saved without loading it.

Turning a plugin on runs its code in your browser, signed in as you, and then in every visitor's. Only add addresses you trust.

Removing a plugin keeps the settings it saved, so they are back if you connect it again.

## Restricting a plugin

On a plugin's access page, choose **Restricted** and list the emails of the people who may use it. They must sign in, so Login required turns on and stays on. A restricted plugin with an empty list lets no one in, admins included. Choosing **Open** again removes the whole list.

SoilHive still shows the plugin's menu entry and page to everyone. The plugin itself turns away the people who aren't on its list, and SoilHive refuses them tokens for its backend. So only a plugin that says it checks access can be restricted, and never one that opens in a new tab. The access column says why when a plugin can't be restricted. The type and access of a plugin show only once it has loaded on the page.

## Further reading

- [Plugin development](frontend/plugin-development.md): the full guide to the plugin tool, the `context`, the map, translations, and a plugin's own backend.
- [Module Federation](frontend/module-federation.md): how SoilHive loads plugins, and the exports it expects.
- `frontend-plugin-example/`: a working plugin that uses every part of the `context`. `plugin-backend-example/` serves it together with a backend.
