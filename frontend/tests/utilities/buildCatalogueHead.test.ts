type HeadModule = typeof import('utilities/buildCatalogueHead');

const loadHead = async (appBaseUrl?: string): Promise<HeadModule> => {
  jest.resetModules();
  (window as unknown as { _env_?: Record<string, string> })._env_ = appBaseUrl === undefined ? {} : { APP_BASE_URL: appBaseUrl };
  return import('utilities/buildCatalogueHead');
};

afterEach(() => {
  delete (window as unknown as { _env_?: Record<string, string> })._env_;
});

describe('buildCatalogueHeadHtml', () => {
  it('names /datasets as canonical and as og:url', async () => {
    const html = (await loadHead('https://soil.example.com')).buildCatalogueHeadHtml('SoilHive - Data catalogue', 'About');

    expect(html).toContain('<link rel="canonical" href="https://soil.example.com/datasets" />');
    expect(html).toContain('<meta property="og:url" content="https://soil.example.com/datasets" />');
  });

  it('carries the title and description', async () => {
    const html = (await loadHead('https://soil.example.com')).buildCatalogueHeadHtml('SoilHive - Data catalogue', 'Every dataset');

    expect(html).toContain('<title>SoilHive - Data catalogue</title>');
    expect(html).toContain('<meta name="description" content="Every dataset" />');
  });

  it('escapes the description', async () => {
    const html = (await loadHead('https://soil.example.com')).buildCatalogueHeadHtml('Title', 'A "quoted" <text>');

    expect(html).toContain('&quot;quoted&quot;');
    expect(html).not.toContain('<text>');
  });
});
