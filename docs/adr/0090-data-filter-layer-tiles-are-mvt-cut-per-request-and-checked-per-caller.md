# Filter Layer tiles are MVT, cut per request and checked per caller

`GET /data-filters/{filterId}/layers/{layerId}/tiles/{z}/{x}/{y}` serves one Mapbox Vector Tile for one **Filter Layer** of `/data-filters/{filterId}/layers` (ADR 0091), cut at request time. The `layerId` alone names what is drawn, so the route has no query parameters. Both kinds give the same MVT shape as Soil Index tiles (ADR 0043): each feature has a `value`, and the map widget colours `value` in the browser from its Classification. So a class edit changes only the style, and the widget draws Soil Index and Filter Layers in the same way. A raster Filter Layer is therefore not an image. It is a grid of at most 64×64 squares per tile, each with the pixel value at its centre. The value is read from the COG with `geotiff` range reads, from the overview closest to the cell size. A vector Filter Layer's feature `value` is the mean of the Feature's matching Observations of the layer's Soil Property and procedure (no procedure for a two-part id). One location can hold several Observations (depths, dates in one year, replicates), so every vector feature also carries `min`, `max`, `count`, the depth range and the licences it averages. Below a fixed zoom, the feature is a cell summary of the same fields, as in ADR 0043.

ADR 0043 left tiles for Features out of scope, for three reasons. This design answers each of them:
- **Access is checked per caller.** A private Dataset's tiles need `preview` (403 without it), as `/soil-data` does. So tile requests to a private layer carry the caller's token.
- **Tiles are not immutable.** Bulk Loads, Archives and Purges change what a tile shows. So responses are `Cache-Control: private` with a short `max-age`, never `immutable`.
- **No snapshot is kept.** Nothing is pre-rendered or stored, so no copy outlives a Purge.

## Considered options

- **PNG raster tiles, coloured on the server.** They look sharper at low zoom. But each class edit fetches every tile again (classes travel in the URL), and the widget needs a second draw path for raster sources.
- **Raw values in an image (Float32 or encoded RGB).** MapLibre cannot colour them without a custom layer.
- **Location-only vector tiles.** They have no value, so the widget cannot classify a vector layer.
- **A `soil_property` query parameter on a per-Dataset layer.** Replaced by ADR 0091: a stored layer id would not be enough to draw the layer again.
