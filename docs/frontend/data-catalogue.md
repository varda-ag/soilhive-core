# Data catalogue

The page that lists every Published Dataset (see `CONTEXT.md`). One page component, `src/pages/DataCatalogue.tsx`, served at two addresses ([ADR 0088](../adr/0088-the-data-catalogue-is-rendered-signed-out-at-datasets-and-in-the-app-at-data-catalogue.md)):

- `/datasets`: server-rendered, with no header, always as a signed-out visitor. Meant for search engines and for embedding in another site.
- `/data-catalogue`: in the app, under the header. Its `canonical` link points at `/datasets`.

## Embedding it in an iframe

```html
<iframe
  id="soilhive-catalogue"
  src="https://<app host><APP_BASE_PATH>/datasets"
  title="SoilHive data catalogue"
  style="width: 100%; border: 0"
></iframe>
```

The page grows with "Show more datasets" and shrinks when a search narrows the list. Inside an iframe it posts its height to the parent each time it changes:

```js
{ type: 'soilhive:resize', height: 1834 } // CSS pixels, a whole number
```

The parent sets the iframe's height from it:

```js
const frame = document.getElementById('soilhive-catalogue');
window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.data?.type !== 'soilhive:resize') return;
  frame.style.height = `${event.data.height}px`;
});
```

- The message format is a contract with the embedding site: change it only together with the site.
- Inside an iframe the app shows no cookie banner and loads no GTM. The embedding site asks for consent and counts its own visitors.
- "Metadata info" and the footer's link open a new tab, so nothing navigates inside the frame.
- Inside a frame the window is the whole page, not the part the visitor sees. So a filter's menu that would open below its field is first checked with an `IntersectionObserver`, which sees the visitor's screen even through a cross-origin frame, and opens above the field if that screen would cut it off.
- Nothing in front of the app may block framing `/datasets` (`X-Frame-Options`, CSP `frame-ancestors`) for the embedding site.

## Maps

Each card's map is OpenStreetMap tiles (`tile.openstreetmap.org`) with the Dataset's bounding box drawn on top (`utilities/staticMap.ts`). Their servers refuse requests with no `Referer`, so the catalogue's pages must not be served with `Referrer-Policy: no-referrer`, and their [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) asks for the "© OpenStreetMap contributors" credit each map shows.
