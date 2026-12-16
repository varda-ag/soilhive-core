import type { PluginConnectionRow } from '../hooks/usePluginConnections';
import { PluginType, type PluginAccessList } from '../types/plugins';

export type AccessUnavailable = 'enable_first' | 'not_loaded' | 'invalid_id' | 'new_tab' | 'no_check';

// The backend's pattern for a pluginId: it refuses any other id, so that Plugin can't have a list
const PLUGIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const canHaveAccessList = (pluginId: string): boolean => PLUGIN_ID_PATTERN.test(pluginId);

// Why a Plugin's access can't be managed, or null when it can. Only a loaded Plugin that says it checks access
// can be Restricted, and never a new-tab one (CONTEXT.md, Restricted). One already Restricted can always be
// managed, so an admin can open it again.
export const accessUnavailableReason = (
  row: PluginConnectionRow | undefined,
  list: PluginAccessList | undefined,
): AccessUnavailable | null => {
  if (!row?.loaded) return row && !row.enabled ? 'enable_first' : 'not_loaded';
  if (!canHaveAccessList(row.loaded.pluginId)) return 'invalid_id';
  if (list?.restricted) return null;
  if (row.loaded.type === PluginType.NEW_TAB) return 'new_tab';
  return row.loaded.checksAccess ? null : 'no_check';
};
