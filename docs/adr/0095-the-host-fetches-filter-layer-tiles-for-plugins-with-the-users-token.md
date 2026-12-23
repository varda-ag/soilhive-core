# The host fetches Filter Layer tiles for plugins, with the user's token

A plugin draws a **Filter Layer** (ADR 0090, 0091) in its own MapLibre map, but a private Dataset's tiles need the caller's `preview` grant, and MapLibre sends no token. So the plugin does not fetch these tiles itself. Its source's tile URLs use the `soilhive-filter-layer://` scheme, and the plugin registers that scheme with MapLibre's `addProtocol` to call `context.fetchFilterLayerTile(url, signal)`. The host checks that the URL names a Filter Layer tile, sends the request to the core API with the user's own token through `httpClient` (with its 401 refresh), and returns the bytes, an empty buffer for a `204`. The user's token stays in host code and goes only to the core, as for every other host call; the function refuses every other path, so a plugin cannot use it to read anything else.

The tile URL does not name the user, but the answer depends on them. So the tile route sends `Vary: Authorization`: without it, the browser would answer another user, or a signed-out one, from its cache for the `max-age` of ADR 0090, and the core would not check the grant. The cost is that a renewed token fetches the tiles again.

## Considered options

- **A Plugin token in a header, added with MapLibre's `transformRequest`** (ADR 0065). It reuses the minting code. But the core never sends a Plugin token to the external entitlements service, so on a deployment with `ENTITLEMENTS_ENDPOINT` the grants from that service do not count and private tiles get `403`. Plugin code would also hold the token. Rejected.
- **No token, public Datasets only.** A map of a private Dataset that its viewer may preview would stay empty. Rejected.
