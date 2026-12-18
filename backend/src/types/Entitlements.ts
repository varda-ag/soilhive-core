import { Capability } from './enums';

/** Flat slug/key -> capability-list map, scoped to a single namespace (see `EntitlementScope`). */
export type CapabilityGrants = Record<string, Capability[]>;

/**
 * Namespaced by scope: keys are slugs (`datasets`), freeform config keys (`configs`) or pluginIds
 * (`plugins`, docs/adr/0092); values are capability lists. Every scope is optional: a raw DB row may genuinely lack a scope it has
 * never been written under (the migration only guarantees `datasets`), and most callers that
 * build a `RequestData` don't care about entitlements at all and pass `{}` as a "none" sentinel —
 * requiring every key everywhere would force that unrelated ceremony onto every such call site.
 * Code that actually reads a scope defaults it with `?? {}`.
 */
export type Entitlements = {
  datasets?: CapabilityGrants;
  configs?: CapabilityGrants;
  plugins?: CapabilityGrants;
};

/** Every namespace `data` can be scoped by, entity-backed or not. */
export enum EntitlementScope {
  DATASETS = 'datasets',
  CONFIGS = 'configs',
  PLUGINS = 'plugins',
}

/** Recognized Config Kinds: a filtered view over `configs`, not a storage namespace (see `EntitlementService.selectByScope`). */
export enum ConfigKind {
  DASHBOARDS = 'dashboards',
}

/** Every value the `scope` query param of `GET /entitlements` may take. Not `plugins`, which PluginAccessService reads per Plugin. */
export type RequestScope = EntitlementScope.DATASETS | EntitlementScope.CONFIGS | ConfigKind;
