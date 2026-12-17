import type { PluginConnectionRow } from 'hooks/usePluginConnections';
import { PluginType, type PluginAccessList } from 'types/plugins';
import { accessUnavailableReason, canHaveAccessList } from 'utilities/pluginAccess';

const loaded = {
  pluginId: 'demo',
  name: 'Demo',
  type: PluginType.SINGLE_PAGE,
  hasMapInfoCard: false,
  requiresAuth: false,
  checksAccess: true,
};
const row = (overrides: Partial<PluginConnectionRow> = {}): PluginConnectionRow => ({
  url: 'https://plugins.example.com/demo/mf-manifest.json',
  enabled: true,
  mustBeLoggedIn: false,
  loaded,
  ...overrides,
});
const OPEN: PluginAccessList = { restricted: false, emails: [] };
const RESTRICTED: PluginAccessList = { restricted: true, emails: [] };

describe('accessUnavailableReason', () => {
  it.each([
    ['no connection', undefined, OPEN, 'not_loaded'],
    ['an enabled Plugin that did not load', row({ loaded: undefined }), undefined, 'not_loaded'],
    ['a disabled Plugin', row({ enabled: false, loaded: undefined }), undefined, 'enable_first'],
    ['a Plugin whose id the backend refuses', row({ loaded: { ...loaded, pluginId: '@acme/viewer' } }), undefined, 'invalid_id'],
    ['a new-tab Plugin', row({ loaded: { ...loaded, type: PluginType.NEW_TAB } }), OPEN, 'new_tab'],
    ['a Plugin that does not check access', row({ loaded: { ...loaded, checksAccess: false } }), OPEN, 'no_check'],
    ['a loaded Plugin that checks access', row(), OPEN, null],
    ['a Plugin whose list is still loading', row(), undefined, null],
    // So an admin can open it again
    ['a Restricted Plugin that stopped checking access', row({ loaded: { ...loaded, checksAccess: false } }), RESTRICTED, null],
    ['a Restricted new-tab Plugin', row({ loaded: { ...loaded, type: PluginType.NEW_TAB } }), RESTRICTED, null],
  ])('answers %s with %s', (_label, connection, list, reason) => {
    expect(accessUnavailableReason(connection, list)).toBe(reason);
  });
});

describe('canHaveAccessList', () => {
  it.each([
    ['demo', true],
    ['Acme.viewer_2-beta', true],
    ['a'.repeat(128), true],
    ['a'.repeat(129), false],
    ['', false],
    ['-demo', false],
    ['@acme/viewer', false],
    ['my plugin', false],
  ])('answers %s with %s', (pluginId, expected) => {
    expect(canHaveAccessList(pluginId)).toBe(expected);
  });
});
