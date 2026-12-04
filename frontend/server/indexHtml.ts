/**
 * The client is built with assetPrefix 'auto', so index.html refers to its own
 * files relatively ("static/js/…", "favicon.ico"). Anchor every relative src
 * and href at the base path, or a deep link would resolve them under its own
 * folder (ADR 0084). Absolute paths, URLs with a scheme, protocol-relative URLs,
 * fragments and empty values stay as they are.
 */
export function anchorRelativeUrls(html: string, basePath: string): string {
  return html.replace(/(\s(?:src|href)=")(?![a-z][a-z0-9+.-]*:|\/|#|")/gi, `$1${basePath}/`);
}

/**
 * A value as JSON to write inside an inline <script>. Every "<" is written as <, which
 * reads back as the same string: otherwise text in the data, such as a Dataset description
 * holding "</script>" or "<!--", would end the script early and the rest would run as HTML.
 */
export function inlineScriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export interface SsrPage {
  // The SSR route pattern rendered, which the client reads back from data-ssr-page to hydrate
  pattern: string;
  html: string;
  head: string;
  dehydratedState: unknown;
}

/**
 * The SPA shell with a server render in it: the head tags in place of the default title, the
 * HTML in the root element, and the React Query state right after envScript, so both are set
 * before any bundle runs. Each replacement is a function: a string one would read "$'", "$&" and
 * "$$" in the Datasets' text as patterns, and paste other parts of the page there.
 */
export function fillSsrPage(baseHtml: string, envScript: string, page: SsrPage): string {
  const withHead = page.head ? baseHtml.replace('<!--ssr-head-->\n    <title>SoilHive</title>', () => page.head) : baseHtml;
  return withHead
    .replace('<div id="root"><!--ssr-outlet--></div>', () => `<div id="root" data-ssr-page="${page.pattern}">${page.html}</div>`)
    .replace(envScript, () => `${envScript}<script>window.__REACT_QUERY_STATE__=${inlineScriptJson(page.dehydratedState)};</script>`);
}
