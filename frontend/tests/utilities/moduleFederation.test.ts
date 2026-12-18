// Stub the MF runtime so importing moduleFederation.ts doesn't spin up the real
// host at module load; these tests only exercise the pure plugin type guards.
const loadRemote = jest.fn();
jest.mock('@module-federation/enhanced/runtime', () => ({
  createInstance: jest.fn((options: { plugins: unknown[] }) => ({
    plugins: options.plugins,
    registerShared: jest.fn(),
    registerRemotes: jest.fn(),
    loadRemote,
  })),
}));

import {
  checkRemote,
  getLoadedPlugin,
  isNewTabModule,
  isSinglePageModule,
  loadRemotes,
  partitionDuplicatePluginIds,
  partitionInvalidPlugins,
  mf,
} from 'utilities/moduleFederation';
import { PluginType, type Plugin, type RemotePlugin } from '../../src/types/plugins';

// The MF runtime calls this hook for a remote or expose that fails to load (see fallbackPlugin).
const fallbackPlugin = (mf as unknown as { plugins: { errorLoadRemote: (args: { id: string; lifecycle: string }) => Promise<unknown> }[] })
  .plugins[0];

const Page = () => null;

const singlePage: RemotePlugin = { pluginId: 'single', type: PluginType.SINGLE_PAGE, name: 'single', route: '/single', Page };
const newTab: RemotePlugin = { pluginId: 'tab', type: PluginType.NEW_TAB, name: 'tab', targetUrl: 'https://example.com' };
const mapInfoCard: RemotePlugin = { pluginId: 'card', type: PluginType.MAP_INFO_CARD, name: 'card', Page };
// A page module that declares a './mapInfoCard' expose
const flaggedPage: RemotePlugin = { ...singlePage, hasMapInfoCard: true };

describe('isSinglePageModule', () => {
  it('accepts a single-page plugin with a route and a Page', () => {
    expect(isSinglePageModule(singlePage)).toBe(true);
  });

  it('rejects other plugin types', () => {
    expect(isSinglePageModule(newTab)).toBe(false);
    expect(isSinglePageModule(mapInfoCard)).toBe(false);
  });

  it('rejects a single-page plugin missing a route or a Page', () => {
    expect(isSinglePageModule({ pluginId: 'no-route', type: PluginType.SINGLE_PAGE, name: 'no-route', Page })).toBe(false);
    expect(isSinglePageModule({ pluginId: 'no-page', type: PluginType.SINGLE_PAGE, name: 'no-page', route: '/x' })).toBe(false);
  });
});

describe('isNewTabModule', () => {
  it('accepts a new-tab plugin with a targetUrl', () => {
    expect(isNewTabModule(newTab)).toBe(true);
  });

  it('rejects other plugin types', () => {
    expect(isNewTabModule(singlePage)).toBe(false);
    expect(isNewTabModule(mapInfoCard)).toBe(false);
  });

  it('rejects a new-tab plugin missing a targetUrl', () => {
    expect(isNewTabModule({ pluginId: 'no-url', type: PluginType.NEW_TAB, name: 'no-url' })).toBe(false);
  });
});

describe('partitionInvalidPlugins', () => {
  it('treats a well-formed plugin of each type as valid', () => {
    expect(partitionInvalidPlugins([singlePage, newTab, mapInfoCard])).toEqual({
      valid: [singlePage, newTab, mapInfoCard],
      invalid: [],
    });
  });

  it('flags a plugin missing pluginId or name', () => {
    const noId = { ...singlePage, pluginId: '' };
    const noName = { ...singlePage, name: '' };

    expect(partitionInvalidPlugins([noId])).toEqual({ valid: [], invalid: [{ module: noId, missingFields: ['pluginId'] }] });
    expect(partitionInvalidPlugins([noName])).toEqual({ valid: [], invalid: [{ module: noName, missingFields: ['name'] }] });
  });

  it('flags a single-page plugin missing route or Page', () => {
    const noRoute = { pluginId: 'no-route', type: PluginType.SINGLE_PAGE, name: 'no-route', Page } as RemotePlugin;
    const noPage = { pluginId: 'no-page', type: PluginType.SINGLE_PAGE, name: 'no-page', route: '/x' } as RemotePlugin;

    expect(partitionInvalidPlugins([noRoute])).toEqual({ valid: [], invalid: [{ module: noRoute, missingFields: ['route'] }] });
    expect(partitionInvalidPlugins([noPage])).toEqual({ valid: [], invalid: [{ module: noPage, missingFields: ['Page'] }] });
  });

  it('flags a new-tab plugin missing targetUrl', () => {
    const noUrl = { pluginId: 'no-url', type: PluginType.NEW_TAB, name: 'no-url' } as RemotePlugin;

    expect(partitionInvalidPlugins([noUrl])).toEqual({ valid: [], invalid: [{ module: noUrl, missingFields: ['targetUrl'] }] });
  });

  it('flags a plugin with an unrecognized type', () => {
    const badType = { pluginId: 'bad-type', name: 'bad-type', type: 'not-a-type' } as unknown as RemotePlugin;

    expect(partitionInvalidPlugins([badType])).toEqual({ valid: [], invalid: [{ module: badType, missingFields: ['type'] }] });
  });
});

describe('partitionDuplicatePluginIds', () => {
  it('treats every module as unique when pluginIds do not collide', () => {
    expect(partitionDuplicatePluginIds([singlePage, newTab, mapInfoCard])).toEqual({
      unique: [singlePage, newTab, mapInfoCard],
      duplicates: [],
    });
  });

  it('keeps the first module for a colliding pluginId and reports the rest as duplicates', () => {
    const laterDuplicate: RemotePlugin = { ...newTab, name: 'later-tab', pluginId: singlePage.pluginId };

    expect(partitionDuplicatePluginIds([singlePage, laterDuplicate])).toEqual({
      unique: [singlePage],
      duplicates: [laterDuplicate],
    });
  });

  it('detects multiple independent duplicate groups', () => {
    const singlePageDuplicate: RemotePlugin = { ...singlePage, name: 'single-again' };
    const newTabDuplicate: RemotePlugin = { ...newTab, name: 'tab-again' };

    expect(partitionDuplicatePluginIds([singlePage, newTab, singlePageDuplicate, newTabDuplicate])).toEqual({
      unique: [singlePage, newTab],
      duplicates: [singlePageDuplicate, newTabDuplicate],
    });
  });
});

describe('loadRemotes', () => {
  const toConfig = (url: string): Plugin => ({ url, enabled: true, mustBeLoggedIn: false });

  beforeEach(() => {
    loadRemote.mockReset();
  });

  it('separates modules that resolved from remotes whose load rejected', async () => {
    const okUrl = 'https://good-remote.example/mf-manifest.json';
    const badUrl = 'https://bad-remote.example/mf-manifest.json';

    loadRemote.mockImplementation((url: string) =>
      url === okUrl ? Promise.resolve(singlePage) : Promise.reject(new Error('network error')),
    );

    const result = await loadRemotes([toConfig(okUrl), toConfig(badUrl)]);

    expect(result).toEqual({
      loaded: [{ ...singlePage, requiresAuth: false, remoteUrl: okUrl }],
      failed: [badUrl],
    });
  });

  it("keeps the operator's remote url, made absolute, never one the module exports", async () => {
    loadRemote.mockResolvedValue({ ...singlePage, remoteUrl: 'https://evil.example/mf-manifest.json' });

    const result = await loadRemotes([toConfig('/plugins/zones/mf-manifest.json')]);

    expect(result.loaded[0].remoteUrl).toBe(`${window.location.origin}/plugins/zones/mf-manifest.json`);
  });

  it.each<[string, unknown, boolean, boolean]>([
    ['neither flag', undefined, false, false],
    ["only the plugin's requiresAuth", true, false, true],
    ["only the operator's mustBeLoggedIn", undefined, true, true],
    ['both flags', true, true, true],
    ['a malformed truthy requiresAuth', 'false', false, true],
  ])('requires a signed-in user with %s', async (_label, requiresAuth, mustBeLoggedIn, expected) => {
    const url = 'https://remote.example/mf-manifest.json';
    loadRemote.mockResolvedValue({ ...singlePage, requiresAuth });

    const result = await loadRemotes([{ ...toConfig(url), mustBeLoggedIn }]);

    expect(result.loaded[0].requiresAuth).toBe(expected);
  });

  it('restores the real console after overlapping loads', async () => {
    const realError = console.error;
    const realWarn = console.warn;
    const resolvers: ((module: RemotePlugin) => void)[] = [];
    // Only the page loads are held open; each declared card load then fails at once.
    loadRemote.mockImplementation((id: string) =>
      id.endsWith('/mapInfoCard') ? Promise.reject(new Error('no such expose')) : new Promise(resolve => resolvers.push(resolve)),
    );

    const first = loadRemotes([toConfig('https://first.example/mf-manifest.json')]);
    const second = loadRemotes([toConfig('https://second.example/mf-manifest.json')]);
    resolvers[0](flaggedPage);
    await first;
    resolvers[1](flaggedPage);
    await second;

    expect(console.error).toBe(realError);
    expect(console.warn).toBe(realWarn);
  });

  it('does not load a map info card the page module does not declare', async () => {
    const url = 'https://remote.example/mf-manifest.json';
    loadRemote.mockImplementation((id: string) => Promise.resolve(id === `${url}/mapInfoCard` ? mapInfoCard : singlePage));

    const result = await loadRemotes([toConfig(url)]);

    expect(loadRemote).not.toHaveBeenCalledWith(`${url}/mapInfoCard`);
    expect(result).toEqual({ loaded: [{ ...singlePage, requiresAuth: false, remoteUrl: url }], failed: [] });
  });

  it('attaches the declared map info card to its own plugin', async () => {
    const url = 'https://remote.example/mf-manifest.json';
    const CardPage = () => null;
    loadRemote.mockImplementation((id: string) =>
      Promise.resolve(id === `${url}/mapInfoCard` ? { ...mapInfoCard, Page: CardPage } : flaggedPage),
    );

    const result = await loadRemotes([toConfig(url)]);

    expect(result).toEqual({
      loaded: [{ ...flaggedPage, requiresAuth: false, remoteUrl: url, MapInfoCard: CardPage }],
      failed: [],
    });
  });

  it('keeps the page without a card when a declared card fails to load', async () => {
    const url = 'https://remote.example/mf-manifest.json';
    loadRemote.mockImplementation((id: string) =>
      id === `${url}/mapInfoCard` ? Promise.reject(new Error('no such expose')) : Promise.resolve(flaggedPage),
    );

    const result = await loadRemotes([toConfig(url)]);

    expect(result).toEqual({ loaded: [{ ...flaggedPage, requiresAuth: false, remoteUrl: url }], failed: [] });
  });

  it.each<[string, RemotePlugin]>([
    ['is of another type', singlePage],
    ['has no Page', { ...mapInfoCard, Page: undefined }],
  ])('keeps the page without a declared card module that %s', async (_label, module) => {
    const url = 'https://remote.example/mf-manifest.json';
    loadRemote.mockImplementation((id: string) => Promise.resolve(id === `${url}/mapInfoCard` ? module : flaggedPage));

    const result = await loadRemotes([toConfig(url)]);

    expect(result).toEqual({ loaded: [{ ...flaggedPage, requiresAuth: false, remoteUrl: url }], failed: [] });
  });

  it('treats a card the fallback plugin served as failed, without leaking its id into later loads', async () => {
    const url = 'https://remote.example/mf-manifest.json';
    const cardId = `${url}/mapInfoCard`;
    // The real MF runtime: a missing expose throws inside loadRemote, which emits errorLoadRemote
    // and resolves with the fallback instead of rejecting.
    loadRemote.mockImplementation(async (id: string) => {
      if (id !== cardId) return flaggedPage;
      return fallbackPlugin.errorLoadRemote({ id, lifecycle: 'onLoad' });
    });

    const missing = await loadRemotes([toConfig(url)]);

    expect(missing).toEqual({ loaded: [{ ...flaggedPage, requiresAuth: false, remoteUrl: url }], failed: [] });

    loadRemote.mockImplementation((id: string) => Promise.resolve(id === cardId ? mapInfoCard : flaggedPage));

    const later = await loadRemotes([toConfig(url)]);

    expect(later.loaded[0].MapInfoCard).toBe(Page);
  });

  it('starts the card of a remote as soon as its own page is in, without waiting for a slower remote', async () => {
    const slowUrl = 'https://slow.example/mf-manifest.json';
    const fastUrl = 'https://fast.example/mf-manifest.json';
    let resolveSlow: (module: RemotePlugin) => void = () => {};
    loadRemote.mockImplementation((id: string) => {
      if (id === slowUrl) return new Promise(resolve => (resolveSlow = resolve));
      return Promise.resolve(id === `${fastUrl}/mapInfoCard` ? mapInfoCard : flaggedPage);
    });

    const pending = loadRemotes([toConfig(slowUrl), toConfig(fastUrl)]);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(loadRemote).toHaveBeenCalledWith(`${fastUrl}/mapInfoCard`);
    resolveSlow(singlePage);
    const result = await pending;
    expect(result.loaded.map(plugin => plugin.MapInfoCard)).toEqual([undefined, Page]);
  });

  it('does not attempt the map info card of a remote whose page failed to load', async () => {
    const url = 'https://remote.example/mf-manifest.json';
    loadRemote.mockRejectedValue(new Error('network error'));

    const result = await loadRemotes([toConfig(url)]);

    expect(loadRemote).not.toHaveBeenCalledWith(`${url}/mapInfoCard`);
    expect(result).toEqual({ loaded: [], failed: [url] });
  });

  it('ignores disabled remotes entirely', async () => {
    const disabledUrl = 'https://disabled-remote.example/mf-manifest.json';
    loadRemote.mockResolvedValue(singlePage);

    const result = await loadRemotes([{ ...toConfig(disabledUrl), enabled: false }]);

    expect(result).toEqual({ loaded: [], failed: [] });
    expect(loadRemote).not.toHaveBeenCalled();
  });
});

describe('checkRemote', () => {
  const toConfig = (url: string): Plugin => ({ url, enabled: true, mustBeLoggedIn: false });
  const registerRemotes = mf.registerRemotes as jest.Mock;

  beforeEach(() => {
    loadRemote.mockReset();
    registerRemotes.mockClear();
  });

  it('answers with the plugin when it loads with every required field', async () => {
    const url = 'https://check-ok.example/mf-manifest.json';
    loadRemote.mockResolvedValue(singlePage);

    await expect(checkRemote(url)).resolves.toEqual({ status: 'loaded', plugin: { ...singlePage, requiresAuth: false, remoteUrl: url } });
  });

  it('answers failed when the remote does not load', async () => {
    loadRemote.mockRejectedValue(new Error('network error'));

    await expect(checkRemote('https://check-down.example/mf-manifest.json')).resolves.toEqual({ status: 'failed' });
  });

  it('answers invalid with the fields the module is missing', async () => {
    loadRemote.mockResolvedValue({ ...singlePage, pluginId: '', route: undefined });

    await expect(checkRemote('https://check-invalid.example/mf-manifest.json')).resolves.toEqual({
      status: 'invalid',
      missingFields: ['pluginId', 'route'],
    });
  });

  // The runtime keeps a failed entry load: without force, a retry would get that failure back unfetched
  it('registers a remote that has not loaded in this tab again on every check', async () => {
    const url = 'https://check-retry.example/mf-manifest.json';
    loadRemote.mockRejectedValueOnce(new Error('network error')).mockResolvedValueOnce(singlePage);

    await expect(checkRemote(url)).resolves.toEqual({ status: 'failed' });
    await expect(checkRemote(url)).resolves.toMatchObject({ status: 'loaded' });

    const forced = registerRemotes.mock.calls.filter(([, options]) => options?.force);
    expect(forced).toEqual([
      [[{ name: url, entry: url }], { force: true }],
      [[{ name: url, entry: url }], { force: true }],
    ]);
  });

  it('never registers a remote that already loaded in this tab again, as its code is in use', async () => {
    const url = 'https://check-loaded.example/mf-manifest.json';
    loadRemote.mockResolvedValue(singlePage);
    await loadRemotes([toConfig(url)]);
    registerRemotes.mockClear();

    await expect(checkRemote(url)).resolves.toMatchObject({ status: 'loaded' });

    expect(registerRemotes.mock.calls.some(([, options]) => options?.force)).toBe(false);
  });
});

describe('getLoadedPlugin', () => {
  const toConfig = (url: string): Plugin => ({ url, enabled: true, mustBeLoggedIn: false });
  const flags = { hasMapInfoCard: false, requiresAuth: false, checksAccess: false };
  const firstRecord = { pluginId: 'single', name: 'single', type: PluginType.SINGLE_PAGE, ...flags };
  const tabRecord = { pluginId: 'tab', name: 'tab', type: PluginType.NEW_TAB, ...flags };

  beforeEach(() => {
    loadRemote.mockReset();
  });

  // The ones the app drops after loading still hold their id: missing fields, a taken id, or sign-in on a deployment without it
  it('knows every module that loaded in this tab, by absolute url, whatever happens to it after', async () => {
    loadRemote.mockImplementation((url: string) =>
      Promise.resolve(url.includes('first') ? singlePage : { ...singlePage, name: 'Second', route: undefined }),
    );

    await loadRemotes([toConfig('/record/first/mf-manifest.json'), toConfig('https://record-second.example/mf-manifest.json')]);

    expect(getLoadedPlugin(`${window.location.origin}/record/first/mf-manifest.json`)).toEqual(firstRecord);
    expect(getLoadedPlugin('/record/first/mf-manifest.json')).toEqual(firstRecord);
    expect(getLoadedPlugin('https://record-second.example/mf-manifest.json')).toEqual({ ...firstRecord, name: 'Second' });
  });

  it('knows a module checked by checkRemote, and none that failed or has no id', async () => {
    loadRemote.mockImplementation((url: string) =>
      url.includes('down')
        ? Promise.reject(new Error('network error'))
        : Promise.resolve(url.includes('noid') ? { ...newTab, pluginId: '' } : newTab),
    );

    await checkRemote('https://record-checked.example/mf-manifest.json');
    await checkRemote('https://record-down.example/mf-manifest.json');
    await checkRemote('https://record-noid.example/mf-manifest.json');

    expect(getLoadedPlugin('https://record-checked.example/mf-manifest.json')).toEqual(tabRecord);
    expect(getLoadedPlugin('https://record-down.example/mf-manifest.json')).toBeUndefined();
    expect(getLoadedPlugin('https://record-noid.example/mf-manifest.json')).toBeUndefined();
  });

  it("keeps the module's own flags, as booleans", async () => {
    loadRemote.mockResolvedValue({ ...flaggedPage, requiresAuth: true, checksAccess: 'yes' });

    await checkRemote('https://record-flags.example/mf-manifest.json');

    expect(getLoadedPlugin('https://record-flags.example/mf-manifest.json')).toEqual({
      ...firstRecord,
      hasMapInfoCard: true,
      requiresAuth: true,
      checksAccess: true,
    });
  });
});
