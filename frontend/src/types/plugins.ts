import type React from 'react';
import type { PluginContext, PluginLoginPageProps } from 'frontend-plugin-types';

export type { PluginContext, PluginLoginPageProps };

// A Plugin Connection: how this deployment loads one Plugin
export interface Plugin {
  url: string; // Remote URL pointing to mf-manifest.json
  enabled: boolean;
  mustBeLoggedIn: boolean;
}

// Who may use a Plugin (ADR 0092): everyone when open, only the emails on its list when restricted
export interface PluginAccessList {
  restricted: boolean;
  emails: string[];
}

export enum PluginType {
  SINGLE_PAGE = 'single-page',
  NEW_TAB = 'new-tab',
  MAP_INFO_CARD = 'map-info-card',
}

// Shape of a loaded remote module as consumed across the app.
export interface RemotePlugin {
  type: PluginType;
  // Authored by the plugin itself (not derived from its config url) so it stays
  // stable across re-hosting/URL changes, and so the plugin can reuse the same
  // id when it calls context.usePluginConfig. Must be globally unique; see
  // partitionDuplicatePluginIds in utilities/moduleFederation.ts.
  pluginId: string;
  name: string;
  description?: string;
  hasMenuItem?: boolean;
  route?: string;
  targetUrl?: string;
  // True if the plugin only works for a signed-in user. loadRemotes folds the
  // operator's Plugin.mustBeLoggedIn into it, so after loading it is the
  // effective requirement (ADR 0042).
  requiresAuth?: boolean;
  // The absolute URL of the plugin's mf-manifest.json, from the operator's config, never from the
  // module. usePluginApi sends calls to its folder by default. Optional: set by loadRemotes only.
  remoteUrl?: string;
  // Specialized plugins below pin the exact component props.
  Page?: React.ComponentType<any>;
  // Set by a page module whose remote also exposes './mapInfoCard' (ADR 0066)
  hasMapInfoCard?: boolean;
  // Set when the plugin reads usePluginAccess and turns away visitors it does not admit. Only then can it be Restricted (ADR 0092)
  checksAccess?: boolean;
  // The Page of that './mapInfoCard' module, attached by loadRemotes, never from the module.
  // Missing on a plugin that sets hasMapInfoCard when its card did not load.
  MapInfoCard?: React.ComponentType<{ context: PluginContext }>;
  // Optional. Shown instead of the host's sign-in prompt when a plugin that requires auth is
  // opened by an anonymous visitor. The host hands it its own sign-in and sign-up.
  LoginPage?: React.ComponentType<PluginLoginPageProps>;
}

// A plugin that opens into a routable application page
export interface SinglePagePlugin extends RemotePlugin {
  type: PluginType.SINGLE_PAGE;
  hasMenuItem: true;
  route: string;
  Page: React.ComponentType<{ context: PluginContext }>;
}

// A plugin that opens into a new tab
export interface NewTabPlugin extends RemotePlugin {
  type: PluginType.NEW_TAB;
  hasMenuItem: true;
  targetUrl: string;
}

// Content a plugin adds to the map's area info card, loaded from its './mapInfoCard' expose
export interface MapInfoCardPlugin extends RemotePlugin {
  type: PluginType.MAP_INFO_CARD;
  Page: React.ComponentType<{ context: PluginContext }>;
}
