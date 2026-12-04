# The Data catalogue is rendered signed-out at /datasets, and in the app at /data-catalogue

**Status:** Accepted

The **Data catalogue** has to be found by search engines and embedded in an iframe on a deployment's own website, and it is also a page of the app, under its header. So one page component is served at two addresses. `/datasets` is rendered on the server with no header, always as a signed-out visitor: the `token` cookie is not read, because the catalogue lists the same Published Datasets to everyone, so the HTML never depends on who asks. Every card is in the HTML, those past the visible count hidden, so crawlers reach every Dataset's Metadata page. `/data-catalogue` is an SPA route under the header, and both name `/datasets` as their `canonical` URL. Inside an iframe, `/datasets` posts its height to the parent page and shows no cookie banner and loads no GTM. If `GET /datasets` fails while rendering, the server sends the SPA shell with 200, as it does for any render error, and the page fetches the Datasets itself.

## Considered options

- **Rendering `/data-catalogue` on the server too**: rejected. The header is built from plugins loaded at runtime through Module Federation, the sign-in state and the theme, so rendering it would mean rendering the whole app shell on the server. And the header link navigates inside the app, so the server would seldom render that page anyway.
- **Rendering `/datasets` with the visitor's token, as the Metadata page does**: rejected. The list is the same for everyone, and an admin's token would bring unpublished Datasets into the HTML.
- **A live MapLibre map on each card**: rejected. Browsers allow only about 8 to 16 WebGL maps per page, and a live map can't be rendered on the server. Each card shows OpenStreetMap tiles under an SVG bounding box: CARTO's raster tiles now need an API key.
- **A fixed iframe height**: rejected. The page grows with every "Show more", which would leave a scrollbar inside the website's page.
- **The cookie banner and GTM inside the iframe**: rejected. The visitor would see a second banner, and where the website and the app are different sites the consent cookie is a third-party cookie that many browsers drop, so the banner would come back on every visit.
- **Answering 503 when the Datasets can't be loaded**: rejected, to keep the server's single fallback for every render error.

## Consequences

- The height message, `{ type: 'soilhive:resize', height }` sent with `postMessage` to any parent, is a contract with the website: changing it breaks the embedding until the website follows.
- Nothing in front of the app may forbid framing `/datasets` (`X-Frame-Options`, CSP `frame-ancestors`) for the website's origin.
- What visitors do inside the iframe is not in the app's analytics.
- OpenStreetMap's tile servers refuse requests with no `Referer`, so nothing may set `Referrer-Policy: no-referrer` on the catalogue's pages. Their usage policy also limits heavy use: much more traffic would call for a tile provider of our own choosing.
- A crawler that reaches `/datasets` while the backend is down indexes a page with no cards until its next visit.
- The website page that holds the iframe may sit at `/datasets` on the same host. A proxy that redirects the app's old URLs under its base path (ADR 0084) must then leave that exact path out.
