# A Run may take one Aggregation Unit per Raster Filter pixel value
**Status:** Accepted

A Data Request or Soil Index Run may name a Raster Filter (`unit_raster_filter_id`) as the source of its Aggregation Units, in place of a File. Each pixel value of that Raster Filter found in the Filter's AOI becomes one **Raster Filter Unit**: the pixels holding that value inside the AOI, made into polygons when the Run resolves its Units and stored as a UserGeometry like any other Unit. The pixels are read at one overview level: the finest whose pixel count over the AOI stays under a budget (`MAX_RASTER_UNIT_PIXELS`, default 250,000). The polygons are never simplified, so a map that draws them shows exactly the areas the Run counted.

- **Keyed by pixel value, not by label.** A pixel value never changes after Installation; mappings can be replaced at any time (ADR 0068). A Unit's label is its value's label when the Run resolves its Units, so two Units may share a label. A value with no label makes no Unit: unlabelled values are usually fill or background codes, and a Filter cannot select them either.
- **The Units split the AOI.** A Feature or Scored Geometry belongs to exactly one Raster Filter Unit. A point on the edge between two Units goes to the one with the lower pixel value. A polygon goes to the Unit it overlaps most, then to the lower pixel value. Units from a File or from the Filter's geometries keep "a Feature in two Units belongs to both": two fields are two places, while two pixel values of one Raster Filter are two answers about one place.
- **The Filter's own `raster_filters`.** When it names the same Raster Filter, its selected values limit which values become Units, and it is not also applied as a mask. Other Raster Filters in it mask as before.
- **Inputs.** `unit_raster_filter_id` cannot be combined with `file_id` or `label_field`. The Raster Filter must be active and enabled, checked at submission and again when the Run starts. The cap on Units applies to the number of values found.
- **Holding the Raster Filter.** While a Run naming it is queued or running, a Raster Filter cannot be deleted, deactivated, or given mappings that would leave it not enabled: 409. A finished Run holds nothing back, because its Units are stored UserGeometries that never read the Raster Filter again.

## Considered options

- **Classify each Feature against the full-resolution raster while the Run computes, with no polygons**: rejected. It is exact against the source raster, but a map that draws polygons at any overview level would disagree with what was counted near class edges. It also needs the raster table for as long as anyone draws the Run, and it makes a Unit something other than a UserGeometry for every Statistics Type and Soil Index Type. If we render aggregation units on the map MapLibre only supports vector data.
- **Build the polygons once, at Raster Filter Installation**: rejected. Making polygons from a whole continent-wide raster is a large one-off job with large storage, it changes Installation (ADRs 0066, 0067), and it needs to be done irrespective of whether the user has the dashboards plugin.
- **One Unit per label**: rejected. A label means different pixels before and after its mappings change; a pixel value does not. Deduplication of labels can be done on the plugin side (e.g. "Cropland #1", "Cropland #2").
- **The overview level the raster mask uses** (`selectOverviewTable`): rejected. It aims at 512 pixels over the AOI, so a large AOI reads pixels of up to 3.2 km, too coarse to place a sampling point.

## Consequences

- An Aggregation Unit is still exactly one UserGeometry, held by a Derived Filter. No Statistics Type or Soil Index Type changes. What changes is resolving the Units and, for Raster Filter Units only, the step that assigns Features and Scored Geometries to them.
- How accurate the Units are depends on the AOI's size: a larger AOI reads a coarser level, so the same point can fall in different Units in two Runs. Each Unit records `raster_filter_id`, `pixel_value` and `raster_resolution_m`.
- A Unit's polygon has about as many vertices as its edge has pixels. The pixel budget is what bounds that, and lowering it trades accuracy for speed.
- `area_m2` is the area of the Unit's pixels inside the AOI. `raster_filtered` is set only when other Raster Filters mask the Run, never for the Unit's own Raster Filter.
- Labels may repeat within a Run, and may differ from the Raster Filter's current mappings. A client that groups by label merges Units itself.
- A Raster Filter deleted between a Run's submission and its start fails that Run at start with a clear error, not halfway through.
- Scores still ignore `raster_filters` as a criterion (ADR 0058). A Raster Filter as the source of Units bounds where a Run scores, which is a question of area, not of criteria.
- An AOI too large to read under the pixel budget even at the coarsest overview fails the Run (`RUN_RASTER_UNITS_AOI_TOO_LARGE`) instead of reading past the budget, as other Runs fail fast over their budgets (ADRs 0038, 0040, 0076).