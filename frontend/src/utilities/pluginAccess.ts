import type { PluginConnectionRow } from '../hooks/usePluginConnections';
import { PluginType, type PluginAccessList } from '../types/plugins';

export type AccessUnavailable = 'enable_first' | 'not_loaded' | 'new_tab' | 'no_check';

// Why a Plugin's access can't be managed, or null when it can. Only a loaded Plugin that says it checks access
// can be Restricted, and never a new-tab one (CONTEXT.md, Restricted). One already Restricted can always be
// managed, so an admin can open it again.
export const accessUnavailableReason = (
  row: PluginConnectionRow | undefined,
  list: PluginAccessList | undefined,
): AccessUnavailable | null => {
  if (!row?.loaded) return row && !row.enabled ? 'enable_first' : 'not_loaded';
  if (list?.restricted) return null;
  if (row.loaded.type === PluginType.NEW_TAB) return 'new_tab';
  return row.loaded.checksAccess ? null : 'no_check';
};
