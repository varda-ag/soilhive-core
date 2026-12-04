import { anchorRelativeUrls, fillSsrPage, inlineScriptJson } from '../../server/indexHtml';

// Shaped like the built dist/client/index.html (assetPrefix 'auto').
const builtHtml = [
  '<link rel="icon" href="favicon.ico">',
  '<script defer src="static/js/index.abc.js"></script>',
  '<link href="static/css/index.abc.css" rel="stylesheet">',
  '<script src="/env-config.js"></script>',
].join('');

it('anchors every relative src and href at the base path', () => {
  expect(anchorRelativeUrls(builtHtml, '/app')).toBe(
    [
      '<link rel="icon" href="/app/favicon.ico">',
      '<script defer src="/app/static/js/index.abc.js"></script>',
      '<link href="/app/static/css/index.abc.css" rel="stylesheet">',
      '<script src="/env-config.js"></script>',
    ].join(''),
  );
});

it('anchors them at the domain root when there is no base path', () => {
  expect(anchorRelativeUrls(builtHtml, '')).toBe(
    [
      '<link rel="icon" href="/favicon.ico">',
      '<script defer src="/static/js/index.abc.js"></script>',
      '<link href="/static/css/index.abc.css" rel="stylesheet">',
      '<script src="/env-config.js"></script>',
    ].join(''),
  );
});

it.each([
  ['an absolute path', '<script src="/env-config.js">'],
  ['a URL with a scheme', '<link href="https://fonts.example.com/a.css">'],
  ['a data URL', '<link rel="icon" href="data:,">'],
  ['a protocol-relative URL', '<script src="//cdn.example.com/a.js">'],
  ['a fragment', '<a href="#main">'],
  ['an empty value', '<a href="">'],
  ['an attribute that only ends in src', '<img data-src="static/a.png">'],
])('leaves %s as it is', (_name, html) => {
  expect(anchorRelativeUrls(html, '/app')).toBe(html);
});

describe('inlineScriptJson', () => {
  const state = { datasets: [{ description: 'Has </script><script>alert(1)</script> and <!-- in it' }] };

  it('writes no "<", so text in the data cannot end the script', () => {
    expect(inlineScriptJson(state)).not.toContain('<');
  });

  it('reads back as the same value', () => {
    // As the browser runs it: a JavaScript expression
    expect(new Function(`return ${inlineScriptJson(state)};`)()).toEqual(state);
  });
});

describe('fillSsrPage', () => {
  // Shaped like the served shell: src/template.html with the env script inlined
  const envScript = '<script>window._env_={};</script>';
  const shell = `<head>${envScript}\n    <!--ssr-head-->\n    <title>SoilHive</title>\n</head><body><div id="root"><!--ssr-outlet--></div></body>`;
  const page = (text: string) => ({
    pattern: '/datasets',
    head: `<title>${text}</title>`,
    html: `<p>${text}</p>`,
    dehydratedState: { text },
  });

  it('puts the head, the HTML and the state in the shell', () => {
    expect(fillSsrPage(shell, envScript, page('Soil'))).toBe(
      `<head>${envScript}<script>window.__REACT_QUERY_STATE__={"text":"Soil"};</script>\n    <title>Soil</title>\n</head>` +
        '<body><div id="root" data-ssr-page="/datasets"><p>Soil</p></div></body>',
    );
  });

  it.each(["$'", '$`', '$&', '$$'])('writes %s in the text as it is', pattern => {
    const filled = fillSsrPage(shell, envScript, page(`Values in ${pattern} per hectare`));
    expect(filled).toContain(`<title>Values in ${pattern} per hectare</title>`);
    expect(filled).toContain(`<p>Values in ${pattern} per hectare</p>`);
    expect(filled).toContain(`{"text":"Values in ${pattern} per hectare"}`);
  });

  it('leaves the head alone when the render has none', () => {
    expect(fillSsrPage(shell, envScript, { ...page('Soil'), head: '' })).toContain('<!--ssr-head-->\n    <title>SoilHive</title>');
  });
});
