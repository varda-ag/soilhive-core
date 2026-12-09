import type { i18n as I18n } from 'i18next';

/**
 * SP-6104: only English has UI text, so each namespace is fetched once from
 * /locales/en whatever the browser language. The module inits i18next on
 * import, so each case re-imports it with its own browser languages.
 */
// tests/__mocks__ replaces react-i18next everywhere; init needs the real one
jest.unmock('react-i18next');

const originalFetch = global.fetch;
let fetchMock: jest.Mock;

const requestedUrls = () => fetchMock.mock.calls.map(([url]) => url);

const loadI18n = async (browserLanguages: string[]): Promise<I18n> => {
  jest.resetModules();
  jest.spyOn(navigator, 'languages', 'get').mockReturnValue(browserLanguages);
  jest.spyOn(navigator, 'language', 'get').mockReturnValue(browserLanguages[0]);
  const { default: i18n } = await import('utilities/i18n');
  await new Promise<void>(resolve => (i18n.isInitialized ? resolve() : i18n.on('initialized', () => resolve())));
  return i18n;
};

beforeEach(() => {
  // The detector caches the language here; a cached one would hide the browser's.
  localStorage.clear();
  fetchMock = jest.fn(async (url: string) =>
    url.startsWith('/locales/en/')
      ? { ok: true, status: 200, text: async () => JSON.stringify({ title: 'Title' }) }
      : { ok: false, status: 404, statusText: 'Not Found' },
  );
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
});

describe('i18n', () => {
  it.each([[['en-US', 'en']], [['en-GB']], [['de-DE', 'de']], [['it-IT']]])(
    'fetches each namespace once from en for %p',
    async browserLanguages => {
      const i18n = await loadI18n(browserLanguages);

      expect(i18n.languages).toEqual(['en']);
      expect(i18n.resolvedLanguage).toBe('en');
      expect(requestedUrls()).toEqual(['/locales/en/common.json']);

      await i18n.loadNamespaces('admin');

      expect(requestedUrls()).toEqual(['/locales/en/common.json', '/locales/en/admin.json']);
    },
  );

  it("finds a plugin's text added under en without fetching it", async () => {
    const i18n = await loadI18n(['en-US', 'en']);

    i18n.addResourceBundle('en', 'plugin', { title: 'Plugin title' });

    // react-i18next's useTranslation suspends until this is true
    expect(i18n.hasLoadedNamespace('plugin')).toBe(true);
    expect(i18n.t('plugin:title')).toBe('Plugin title');
    expect(requestedUrls()).toEqual(['/locales/en/common.json']);
  });
});
