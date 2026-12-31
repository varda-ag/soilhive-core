# Asynchronous Jobs

Long-running operations are handled as background jobs backed by [pg-boss](https://github.com/timgit/pg-boss), a PostgreSQL-based job queue. All jobs are created through the same endpoint and polled through a shared status API.

## Common API

**Enqueue a job**
```
POST /jobs
```

**List jobs for the authenticated user**
```
GET /jobs
```

**Poll job status**
```
GET /jobs/{jobId}
```

**Cancel a job**
```
DELETE /jobs/{jobId}
```

Job status values: `created`, `active`, `completed`, `cancelled`, `failed`.

**Dataset lock.** While a dataset has a `bulk-load`, `raster-load`, `bulk-delete`, `version-reset`, `version-discard` or `version-publish` job `created` or `active`, another job on those queues and every dataset edit (`PATCH`/`DELETE /datasets/{id}`, the `dataset-file-mapping` writes, `POST …/soil-data` except the bulk load's own internal-request batches) return 409. A `version-publish` locks two datasets: the one it publishes into, named by `dataset_id`, and the dataset version it publishes, named by `version_id`. `file-to-db` neither locks nor is refused. A `created` job is shown to privileged callers as the dataset's `queued_job` (ADR 0042).

**Published datasets.** A `bulk-load` or `raster-load` of a PUBLISHED dataset is refused with 409: data is added to it through a dataset version (ADR 0077). The one exception is a `raster-load` with no file to ingest, which only removes the layers of removed files and leaves the dataset PUBLISHED. A load no longer hides the dataset while it runs: it ends LOADED, and a failed one leaves the status as it was.

**Job identity.** A job records the **Subject** of whoever submitted it in `created_by` — the token's `email` claim, else `client_id`, else `sub` (ADR 0022). The same value governs two things: which jobs `GET /jobs` lists and who may poll or cancel one, and which entitlements the processor resolves. Processors hold no raw token, so they re-derive entitlements from `everyone` plus the Subject's local rows; entitlements that exist only at the external endpoint are visible at enqueue time but not to the processor.

---

## `file-to-db`

Converts an uploaded geospatial file into a raw PostgreSQL table, which the cleaning, the preview and `bulk-load` read.

This step needs the file's column mapping, so it runs after the mapping is saved. It must complete before `bulk-load` can run on the same file.

**Trigger**
```json
POST /jobs
{
  "type": "file-to-db",
  "file_id": "<file_id>"
}
```

**Sequence of operations**

1. Retrieve the file record and its column mapping. A LOADED file, a raster file and a file with no mapping are refused.
2. For a long file (the mapping holds `long_format`), pivot it: see below. Otherwise:
3. If the file is a ZIP archive, extract its contents to a temporary directory.
4. Read the geometry as the mapping says (longitude/latitude pair or a native geometry field).
5. Use GDAL to open the source file — supports GeoJSON, Shapefile, GeoPackage, GML, KML, and other OGR-compatible formats.
6. Reproject all geometries to EPSG:4326 (WGS84).
7. Create a raw staging table named `file_<file_id>_raw` in PostgreSQL with sanitised field names and a `geometry` column.
8. Drop `file_<file_id>_long`, if the file was staged as long before, and the `long_format_stats` of its metadata.
9. Clean up any temporary extraction directories.

**Long files** (ADR 0081). `file_<file_id>_raw` is built from `file_<file_id>_long`, which `long-stage` wrote, with no second read of the file: one row per location, depth, date, license and horizon, and one text column (`s1`, `s2`, …) per mapped Measurement Type. Rows of a Measurement Type the mapping leaves out, rows with no value and exact repeats are left out. The job counts them and stores the counts in the file's metadata as `long_format_stats`; the preview stats return them as `long_format`. It fails when `long-stage` is queued or running for the file, or when `file_<file_id>_long` is missing, in which case the file must be staged again.

The file ends STAGED, or PENDING when the job fails.

Changing the CRS of a STAGED file (`PATCH /files/{fileId}`) sets it back to PENDING and drops its raw table, which was reprojected from the old one: it needs a new `file-to-db`, and a long file a new `long-stage` first. The change is refused with 409 while this job runs for the file, or while a load or purge of its dataset is queued or running.

---

## `long-stage`

Copies a long file, as it is, into `file_<file_id>_long`, for the measurement types endpoint (`GET /files/{fileId}/measurement-types`) to list and `file-to-db` to pivot (ADR 0081).

**Trigger**
```json
POST /jobs
{
  "type": "long-stage",
  "file_id": "<file_id>"
}
```

The upload does not queue it. The client queues it once the file is long and its geometry and CRS are known: right after the upload when `detected_format` is `long` and nothing is missing, or when the user switches the file to long or sets the geometry or CRS. It must be queued again when the geometry, latitude, longitude or CRS changes, since those are read as `file-to-db` reads them; nothing checks that the staged table is current.

The mapping is not saved while the user sets the geometry, so the job can name the columns itself: `"geom_col"`, or `"lat_col"` and `"lon_col"` together (anything else is a 400). They are read ahead of the saved mapping, which is read ahead of the detected columns; as in `file-to-db`, none of them applies when the file has a geometry of its own. The job fails with `LS_COLUMN_NOT_FOUND` for a column the file does not have, and with `LS_GEOMETRY_NOT_FOUND` when no geometry is given, saved or detected.

The stages of one file run one at a time, in the order they were sent, so the last one sent decides the table: the queue's pg-boss policy is `singleton`, and each job is keyed by the file's id. A policy is set only when its queue is created, so a database where `long-stage` was created before this needs the queue deleted while it is empty, then created again by a restart. Other columns are copied as text, so a code such as `007` is kept. Only the first layer of the file is read. The file stays PENDING, and a LOADED file is refused.

`file_<file_id>_long` is dropped by `bulk-load` with the raw table, by a `file-to-db` run that stages the file as wide, and, for a file that is deleted or loaded, by the daily orphan cleanup.

---

## `bulk-load`

Reads data from raw staging tables, applies the configured column mapping, and writes the records into the dataset as indexed soil observations.

**Trigger**
```json
POST /jobs
{
  "type": "bulk-load",
  "dataset_id": "<dataset_id>",
  "delete_source_files": true
}
```

`delete_source_files` is optional. When `true`, the original uploaded files are removed from storage after ingestion. A load into a dataset version refuses it with 400: a `version-reset` loads the version's files again from their uploads, so they're deleted at publish instead.

**Sequence of operations**

1. Refuse a PUBLISHED dataset (see **Published datasets** above). The dataset's status is left as it is while the load runs.
2. Retrieve the dataset's staged files and their file-to-dataset mappings. Files already LOADED are skipped.
3. For each staged file:
   - Fetch the data mapping configuration.
   - Read records from the raw staging table in batches of 100.
   - Group every 10 records into a payload and send it to the internal endpoint `POST /datasets/{datasetSlug}/dataset-file-mapping/{datasetFileMappingId}/soil-data` using an internal service token.
   - Mark the file as `LOADED`.
   - Drop the raw staging table (`file_<file_id>_raw`), and for a long file `file_<file_id>_long`.
   - Delete source files from storage if requested.
4. Recalculate and persist dataset metadata: observation count, depth range, sampling date range, spatial extent, measured properties, and licence information. The dataset ends LOADED.

---

## `export`

Exports soil data matching a saved filter to a downloadable archive in a user-selected geospatial format.

**Trigger**
```json
POST /jobs
{
  "type": "export",
  "filter_id": "<uuid>",
  "format": "csv|xlsx|gpkg|shp|geojson",
  "dataset_ids": ["<dataset_id>", "..."],
  "anonymous": false,
  "public_homepage_url": "https://...",
  "public_metadata_urls": {
    "<dataset_id>": "https://..."
  }
}
```

`anonymous`, `public_homepage_url`, and `public_metadata_urls` are optional. The `DOWNLOAD` capability is enforced for each dataset in `dataset_ids`. While administrators require a signed-in user to export (`exportRequiresSignIn` in the theme config's `exportLimits`), a request without a token is refused with 401 before any dataset is checked (ADR 0075).

A signed-in caller submitting an export identical to one of theirs still queued or running gets that job back with `200` instead of a new one (ADR 0074). Anonymous exports always start a new job.

**Sequence of operations**

1. Validate the requested format and create a temporary working directory.
2. Estimate the total record count for progress reporting.
3. Generate a `README.pdf` with dataset metadata and licence information.
4. Initialise a format-specific `GeoFileWriter` (CSV, XLSX, GeoPackage, Shapefile, or GeoJSON).
5. Fetch soil data in configurable batches, checking for cancellation before each batch:
   - Group records by measured property.
   - Append each group to the output file.
   - Update `progress_percentage` and cursor position on the job record after each batch.
6. Continue until all records are consumed.
7. Zip the working directory contents.
8. Move the archive to the download storage location.
9. Set the job state to completed with a `download_path` and `download_filename`.

When the job is retrieved via `GET /jobs/{jobId}`, the `download_path` is returned as a short-lived pre-signed URL (30-minute expiry).

---

## `data-requests`

Computes an analytical product over the spatial areas matching a filter. `statistics_type` chooses which product; the areas are resolved identically for every type, and only what is computed over them differs.

| `statistics_type` | Product | Output key |
|---|---|---|
| `descriptive` | Count, extremes, mean, spread and percentiles of one variable, per dataset, area, year window and depth bucket | `data` on `GET /data-requests/{id}` |
| `class-distribution` | Percentage or number of one soil property's observations in each caller-supplied class, per dataset, area, year window and depth bucket | `data` on `GET /data-requests/{id}` |
| `value-range` | How many observations of one soil property match, at how many locations, and their lowest and highest values, for the whole request and per dataset | `data` on `GET /data-requests/{id}` |
| `correlation` | Pearson r, Spearman rho and the least-squares fit between two soil properties at the same locations, plus a sample of the points, per dataset, area, year window and depth range | `data` on `GET /data-requests/{id}` |

> **This queue is not reached through `/jobs`.** A data request is submitted, read and deleted through `/data-requests`, which applies a different rule at every point: anyone holding the id may read it, and `DELETE` destroys the record rather than only cancelling the run. `GET` and `DELETE /jobs/{jobId}` report a data-requests job as **not found** (docs/adr/0037).

> Not to be confused with `GET /datasets/{datasetId}/dataset-file-mapping/{id}/soil-data/stats`, which returns an ingest **cleaning report** — how many raw cells and rows were rejected. The two are unrelated.

**Trigger**
```json
POST /data-requests
{
  "statistics_type": "descriptive",
  "filter_id": "<uuid>",
  "variable": { "type": "soil-property", "id": "ph" },
  "time_aggregation": 1,
  "file_id": "<file_id>",
  "dataset_ids": ["<dataset_id>", "..."],
  "label_field": "field_name"
}
```

`statistics_type`, `filter_id`, `variable` and `time_aggregation` are required — there is **no default**. `correlation` takes `variable_x`, `variable_y` and `measure` instead of `variable`. Parameters the chosen type does not use are **rejected with a `400`, not ignored**: `variable` applies to every type except `correlation`, `depth_ranges` to `descriptive`, `class-distribution` and `correlation`, `classes`, `class_count`, `class_method` and `value_type` to `class-distribution` only, and `variable_x`, `variable_y` and `measure` to `correlation` only. `dataset_ids` applies to every type. Unknown properties are rejected by the same rule, which includes `type` and `anonymous`: both were `/jobs` concepts and neither has a meaning here. A missing or unrecognised `statistics_type` is a `400` on submission, and a job that somehow reaches the processor without a usable one fails rather than falling back to `descriptive`.

**No token is required.** A token, if sent, decides only which datasets the run may read — without one it resolves public datasets only — and is never consulted again. It does not decide who may read or delete the result: the returned `id` is the whole of that permission, so passing it on passes on the data *and* the power to erase it.

**Attached requests.** With `"config_id": "plugin:{pluginId}:{id}"` the request is attached to that plugin config item, which must already exist and on which the caller needs `write`. `GET` then also requires `read` on the item, `DELETE` requires `write`, and deleting the item destroys the request (docs/adr/0041). Both answer `404` before `403`.

### Aggregation areas

> This section applies to **`soil-indexes` as well as `data-requests`**: both are *runs*, and a run resolves its areas the same way whichever product it computes.

Statistics are grouped by **aggregation unit**, and each unit is one stored filter geometry:

- **without `file_id`** — one unit per geometry of `filter_id`;
- **with `file_id`** — one unit per geometry in that file. **The filter's own geometries are then not used**: `filter_id` contributes only its criteria. The file's geometries are stored and attached to a new *derived* filter, whose id is returned as `derived_filter_id`;
- **with `unit_raster_filter_id`** — one unit per labelled pixel value of that map-based filter found in `filter_id`'s geometries. See [Units from a map-based filter](#units-from-a-map-based-filter).

Either way the geometries are read back from `GET /data-filters/{filterId}/geometries`, which returns one GeoJSON Feature per unit whose `id` is the `unit_id` used throughout the output. A derived filter stores no geometries inline, so that endpoint is the only way to read them. It pages with an opaque `cursor`: pass the previous response's `next_cursor` until it comes back `null`.

A file supplying units must be a spatial vector file with a known EPSG code and only polygon or multipolygon geometries; a multipolygon counts as **one** unit. Equivalent geometries collapse into one unit that keeps every source `record_id`. The number of units is capped by `MAX_AGGREGATION_UNITS` (default 2000; `DATA_REQUESTS_MAX_UNITS` is the deprecated former name, still honoured) and the job fails above it rather than dropping areas silently.

#### Units from a map-based filter

`unit_raster_filter_id` names a map-based filter (a raster filter, docs/adr/0086) whose classes become the units. It cannot be combined with `file_id` or `label_field`, and the filter must be active and labelled: otherwise submission answers `404`, and a run whose filter was turned off since fails at start with `RUN_RASTER_FILTER_UNAVAILABLE`.

- **One unit per pixel value**, not per label: the pixels holding that value inside `filter_id`'s geometries (the area of interest), made into polygons when the run starts. Values with no label are left out. `RUN_NO_RASTER_UNITS` fails a run that finds no labelled value in the area. The cap counts the values found.
- **The filter's own `raster_filters`.** When it selects values of the same map-based filter, only those become units, and that filter is not also applied as a mask. Other map-based filters in it still mask, and set `raster_filtered`.
- **Accuracy.** The pixels are read at the finest level whose pixel count over the area's bounding box stays under `MAX_RASTER_UNIT_PIXELS`: the full resolution, then overviews 2 to 32 times coarser. The box counts, not the area itself, because the pixels are read as one raster over it: two small areas far apart cost every pixel between them. A larger or more spread-out area therefore gets coarser units. The polygons are never simplified. `RUN_RASTER_UNITS_AOI_TOO_LARGE` fails a run whose bounding box is over the budget even at the coarsest level.
- **The units split the area.** Each observation or score counts in exactly one of them: a point on the edge between two units goes to the lower pixel value, and a polygon to the unit it overlaps most, then to the lower pixel value. Units from a file or from the filter's geometries may overlap instead, and a feature in two of them counts in both.
- **What each unit records.** `pixel_value`, `raster_filter_id`, and `raster_resolution_m`, the pixel size it was made from; all three are `null` on other units. `label` is the value's label when the run started, so two units may share one, and later label changes never reach a run. `area_m2` is the area of its pixels inside the area of interest.
- **The derived filter** holds the units like a file's, is named after the map-based filter, and records it as `source_raster_filter_id`.

While a run that takes its units from a map-based filter is queued or running, the filter cannot be deleted, turned off, or have all its labels removed: each answers `409`. A finished run holds nothing back, since its units are stored geometries.

All of the above holds for **every** product on **either** queue, cap included: the output of each grows with the number of units, so the same ceiling applies. `derived_filter_id`, `unit_count` and `units[]` are likewise always written — by the shared run machinery, before the product runs, so no product can omit them.

## `data-requests` — `descriptive`

Summary statistics for box plots and tiles, bucketed like `class-distribution` (`time_aggregation`, `depth_ranges`, including `"none"` to pool all years):

```jsonc
{
  "soil_property": "ph", "standard_unit": "pH",
  "overall": [ /* per dataset and bucket over the whole request, each observation once; no unit_id */ ],
  "results": [
    { "dataset_id": "lucas-2018", "unit_id": "…", "year_start": 2018, "year_end": 2018,
      "n_observations": 57, "n_features": 41,
      "min": 4.1, "p05": 4.6, "p25": 5.4, "median": 6.1, "p75": 6.8, "p95": 7.5, "max": 8.2,
      "mean": 6.052, "stddev": 0.874,
      "lower_fence": 3.3, "upper_fence": 8.9, "n_outliers_low": 0, "n_outliers_high": 1,
      "whisker_low": 4.1, "whisker_high": 7.9,
      "depth_min": 0, "depth_max": 30, "laboratory_methods": ["pH in water (1:2.5)"] }
  ]
}
```

- Figures are rounded to 3 decimals; empty fields (`stddev` below 2 values, `horizons`, `laboratory_methods`, `depth_*`) are absent.
- Outliers use Tukey fences (p25 - 1.5·IQR, p75 + 1.5·IQR); whiskers are the most extreme values inside them, as a box plot draws.
- No histogram: use `class-distribution` with `class_count` + `equal-interval`.
- The run fails if `overall` + `results` rows exceed `DATA_REQUESTS_MAX_CELLS`; nothing is truncated (docs/adr/0040).

### Filtering

Identical to `GET /data-filters/{filterId}/coverage`, including raster filters, dataset status and visibility.

`PREVIEW` is enforced per dataset. Naming a dataset you cannot preview is rejected on submission with `403`; when `dataset_ids` is omitted, datasets you cannot preview are skipped. Which ones were skipped is written to the server log only — a caller cannot tell from the job that anything was left out.

**Sequence of operations**

1. Resolve the filter and build the aggregation units, creating the derived filter when `file_id` or `unit_raster_filter_id` is given.
2. Select the datasets the filter matches, applying `PREVIEW`.
3. Resolve the units to sampling locations (features) intersecting them: each to exactly one unit when the units come from a map-based filter.
4. Collect the matching observations into a staging table, one row per observation.
5. Aggregate: `overall` per (dataset, bucket) over the whole request, then per (dataset, unit, bucket).
6. Write progress into the job data.
7. Record the outcome — the payload, or the reason there is none — as a `data_requests` row keyed by the job id.

### Reading it back

```
GET /data-requests/{id}
```

```jsonc
{
  "id": "…",                       // the job's id, and the whole of the permission to read this
  "status": "completed",           // pending | running | completed | failed
  "created_at": "…",
  "completed_at": "…",
  "progress_percentage": 100,      // absent once the run has been removed by retention
  "progress_description": "…",     // likewise
  "message": null,                 // why it failed; null otherwise
  "request": { /* what was asked, plus the resolved units, derived_filter_id and unit_count */ },
  "data": { /* the Statistics Type's payload */ }
}
```

`request` carries the resolved `units[]` for a reason: `unit_id` in the payload is an opaque identifier, and the units are the only place its label and area appear — so the result stays interpretable after the run is gone.

**Lifetime.** Progress comes from the run, which pg-boss keeps for 30 days; the request and its result are kept indefinitely, until deleted. Every terminal outcome is recorded, success or failure — but a **cancelled** run records nothing, because cancelling is how a data request is destroyed.

```
DELETE /data-requests/{id}
```

Cancels the run if it is still in progress and permanently deletes the request and its result. `204` if either happened, `404` if neither was there. Irreversible, and open to anyone holding the id — including anyone it was shared with — unless the request is attached, when it requires `write` on the config item.

## `data-requests` — `class-distribution`

The share (or number) of one variable's values in each **class**, per dataset, area, **year window** and depth bucket. Datasets and filtering are as for `descriptive`.

```json
POST /data-requests
{
  "statistics_type": "class-distribution",
  "filter_id": "<uuid>",
  "variable": { "type": "soil-property", "id": "ph" },
  "classes": [
    { "name": "Acid", "max": 6.5 },
    { "name": "Neutral", "min": 6.5, "max": 7.5 },
    { "name": "Alkaline", "min": 7.5 }
  ],
  "value_type": "percentage",
  "time_aggregation": 3,
  "depth_ranges": "standard"
}
```

Checked on submission (`400` on failure):

- **`variable`** (required): an existing soil property, which the filter's `soil_properties` must allow if set. A soil index run is also accepted (see below).
- **`classes`** (1-20) or **`class_count`** + **`class_method`**, exactly one of the two:
  - `classes`: `{ name, min?, max? }`, `[min, max)`, at least one bound, no overlaps, unique names, `unclassified` reserved.
  - `class_count` (3-20, total) + `class_method` generates them once per request from the matching observations (each counted once). The first and last classes are open-ended. `equal-interval` uses equal readable widths (`4.0-4.8`) over the 1st-99th percentile range, which suits histograms. `quantile` gives about equal counts per class. Equal edges merge, so fewer classes may come back.
- **`value_type`** (required): `percentage` or `count`.
- **`time_aggregation`** (required, 1-10 or `"none"`): years per window, aligned to multiples (with 3, 2019 is always in 2019-2021). Undated observations get `year_start`/`year_end` `null`; `"none"` pools every year and drops the year keys.
- **`depth_ranges`** (default `none`): `none` pools all depths. `standard` groups by the Standard Depth Ranges of the active Depth Range Set (0-30, 30-100, 100-200 cm and deeper than 200 by default; super-admins can change them, docs/adr/0096). A layer takes the range holding more than half of its depth interval, or, when its midpoint is on an edge, the deeper one: a 0-30 cm composite lands in 0-30, a 0-60 in 30-100. A depth bound the layer didn't record is its dataset's (`soil_depth`). A layer with no range goes in the null bucket: a bound missing on it and its dataset, or a depth spread over ranges (0-300 cm). Each request uses the set active when it runs and records none: read the ranges from `depth_start`/`depth_end`, never hard-code them.

**Output**: one flat row per distribution, with `classes` ready for recharts:

```jsonc
{
  "soil_property": "ph",
  "standard_unit": "pH",
  "classes": [                          // the request's classes, or the generated ones
    { "name": "Acid", "max": 6.5 },
    { "name": "Neutral", "min": 6.5, "max": 7.5 },
    { "name": "Alkaline", "min": 7.5 }
  ],
  "observed_min": 3.9,                  // request-wide extremes
  "observed_max": 8.4,
  "results": [
    {
      "dataset_id": "lucas-2018",
      "unit_id": "…",
      "year_start": 2016, "year_end": 2018,
      "depth_start": 0, "depth_end": 30,    // only with depth_ranges standard; depth_end null alone for the last, open range; both null: no range
      "depth_min": 0, "depth_max": 30,      // span of the layers behind the row
      "n_observations": 57, "n_features": 41,
      "classes": [
        { "name": "Acid", "value": 42.105 },
        { "name": "Neutral", "value": 50.877 },
        { "name": "Alkaline", "value": 5.263 },
        { "name": "unclassified", "value": 1.754 }
      ]
    }
  ]
}
```

- Values sum to 100 (percentages, 3 decimals) or to `n_observations`. Every class appears in every row, and `unclassified` comes last, only when above 0.
- Rows are never pooled across datasets. Empty rows are omitted and small ones kept, so check `n_observations`. An observation in two overlapping areas counts in both.
- Generated classes live in `data`, not `request`, so two runs may differ. With no matches, generated `classes` is `[]` and the extremes are absent.

**Size**: the run fails if rows × (classes + 1) exceeds `DATA_REQUESTS_MAX_CLASS_ENTRIES`. It never truncates (docs/adr/0038).

## `data-requests` — `value-range`

How many values of one variable match, at how many locations, and their lowest and highest values. Use it before choosing classes by hand. `variable` follows the `class-distribution` rules, and the other types' parameters are a `400`.

```json
POST /data-requests
{
  "statistics_type": "value-range",
  "filter_id": "<uuid>",
  "variable": { "type": "soil-property", "id": "ph" },
  "time_aggregation": 1
}
```

```jsonc
{
  "soil_property": "ph",
  "standard_unit": "pH",
  "n_observations": 612, "n_features": 540, "min": 3.9, "max": 41.0,   // whole request, all years, each observation once
  "windows": [                                                // absent with time_aggregation "none"
    { "year_start": 2018, "year_end": 2018, "n_observations": 212, "n_features": 140, "min": 3.9, "max": 8.4 },
    { "year_start": 2021, "year_end": 2021, "n_observations": 400, "n_features": 400, "min": 5.1, "max": 41.0 }
  ],
  "datasets": [                                               // per dataset and window; no year keys under "none"
    { "dataset_id": "farm-grid",  "year_start": 2021, "year_end": 2021, "n_observations": 400, "n_features": 400, "min": 5.1, "max": 41.0 },
    { "dataset_id": "lucas-2018", "year_start": 2018, "year_end": 2018, "n_observations": 212, "n_features": 140, "min": 3.9, "max": 8.4 }
  ]
}
```

- The top-level figures always span all years: the same values generated classes come from.
- Only datasets and windows with matches are listed. With no match: `n_observations: 0`, `n_features: 0`, no `min`/`max`, empty lists.
- No size limit, since output grows with datasets only.

## `data-requests` — `correlation`

How two soil properties vary together at the same locations: the data for a scatter plot.

```json
POST /data-requests
{
  "statistics_type": "correlation",
  "filter_id": "<uuid>",
  "variable_x": { "type": "soil-property", "id": "clay" },
  "variable_y": { "type": "soil-property", "id": "soc" },
  "measure": "median",
  "depth_ranges": "standard",
  "time_aggregation": 3
}
```

```jsonc
{
  "x": { "soil_property": "clay", "standard_unit": "%" },
  "y": { "soil_property": "soc", "standard_unit": "g/kg" },
  "min_points": 10,
  "max_points": 1000,
  "overall": [                                     // per dataset × window × depth range, each location once
    { "dataset_id": "lucas-2018", "year_start": 2018, "year_end": 2020, "depth_start": 0, "depth_end": 30,
      "n_points": 1240, "pearson_r": -0.412, "spearman_rho": -0.398, "r_squared": 0.17, "slope": -0.21, "intercept": 31.5 }
  ],
  "results": [                                     // the same per area, with the points
    { "dataset_id": "lucas-2018", "unit_id": "<uuid>", "year_start": 2018, "year_end": 2020, "depth_start": 0, "depth_end": 30,
      "n_points": 1240, "pearson_r": -0.412, "spearman_rho": -0.398, "r_squared": 0.17, "slope": -0.21, "intercept": 31.5,
      "points_truncated": true, "x": [12.1, 30.4, "…"], "y": [25.3, 18.9, "…"] }
  ]
}
```

- **Rules.** Both variables must be soil properties (soil indexes are a `400`), exist, be admitted by the filter's `soil_properties`, and be different (an old slug and the current slug of one property are the same property). `measure` (`mean` or `median`) and `depth_ranges: "standard"` are required.
- **Pairs.** Per dataset, location, year window and standard depth range, each property's values are reduced with `measure`, then x and y are paired. A location with only one of the two gives no point. Layers pair by Standard Depth Range (as `depth_ranges: standard` above), so clay at 0–30 cm pairs with soc at 0–10 and 10–30 cm (all in 0–30), not with soc at 30–60 cm. A depth bound a layer didn't record is its dataset's; layers with no range (a bound missing on them and their dataset, or spread over ranges) are left out; undated layers go to the null year window. Datasets are never pooled.
- **Statistics.** `n_points` is always present. `pearson_r`, `spearman_rho` (Pearson of average ranks), `r_squared` (`pearson_r²`), and `slope`/`intercept` (least squares of y on x) are absent together below `min_points` or when x or y does not vary. `slope` and `intercept` keep 3 significant digits, so a small slope (mg/kg against %) is not rounded to 0, and are 0 when they are within floating-point error of 0 for the scale of the data (an exact y = 3x has intercept 0, not 2.84e-15); the other statistics and the points are rounded to 3 decimals.
- **Points.** `x[i]` and `y[i]` are one location; their order has no meaning. A `results` row sends at most `max_points`. Above it `points_truncated` is `true` and the points are a fixed-seed sample (the same request gives the same sample); the statistics still use every point. `overall` rows carry no points.
- **Overlapping areas.** A location is in each area's row, and counts once in `overall`.
- **Size.** The run fails before the statistics when `overall` + `results` rows exceed `DATA_REQUESTS_MAX_CELLS`, or when the points sent (over all rows, at most `max_points` each) exceed `DATA_REQUESTS_MAX_CORRELATION_POINTS` (default 500,000; docs/adr/0076). Use fewer areas or datasets, or `time_aggregation: "none"`. A chart that combines N datasets or areas can still have N × `max_points` points.

## `data-requests` — over a soil index run's scores

`class-distribution` and `value-range` can read a completed [`soil-indexes`](#soil-indexes) run's scores instead of observations (docs/adr/0039):

```json
"variable": { "type": "soil-index", "id": "<soil index run id>" }
```

- The id must be a completed run, and holding it is the permission to read its scores. Any unusable id gives the same `400`.
- A score belongs to the areas containing its representative point.
- Of the filter's criteria only `min_sampling_date` and `max_sampling_date` apply (docs/adr/0058). A score's year counts as the whole year, so it is kept when that year overlaps the range, and a `null` bound keeps only scores with no year. The other criteria are ignored.
- Scores have no dataset, depth or location, so `dataset_ids` and `depth_ranges` are `400`s, rows have no `dataset_id`/`n_features`, and a value range has no `datasets`. Scores with no year fall in the no-year window.
- Output opens with `run` and `soil_index_type` (absent for an empty run) instead of `soil_property`/`standard_unit`, and counts are `n_scores` instead of `n_observations`.

## `soil-indexes`

Computes a **soil index** — a set of scored geometries from a named methodology — within the areas matching a filter. The areas are resolved exactly as for `data-requests`; only the product differs.

| `soil_index_type` | Product |
|---|---|
| `crea-index` | **Mock:** 50,000 scored points spread over the areas in proportion to their size, each with a value in [0, 1) to 3 decimals and a year from 2015 to 2024. Seeded by area, so the same areas always get the same points. When `MOCK_SOIL_INDEX_DATA` is set, the mock scores that CSV's rows inside the areas instead: one score per row, even where areas overlap or meet, numbered in the file's `id` order. The rest of each row is kept as the score's `metadata`. |

> Not to be confused with the **DAI**, which is also an index but scores *data availability* per map cell and is computed by the `refresh-dai-stats` job. The two share nothing.

**Endpoints.** A soil index run has its own resource, with the same rules as a data request (ADR 0044). `POST /jobs` no longer accepts `soil-indexes`, and `/jobs/{jobId}` answers 404 for one.

| Endpoint | Does |
|---|---|
| `POST /soil-indexes` | Submits a run and returns it as `pending`. |
| `GET /soil-indexes/{runId}` | Status, progress while the job exists, `message` on failure, the full `request` with its resolved `units[]`, and once completed `data: { score_count, bounds, tiles }`. Readable after the job is gone. |
| `DELETE /soil-indexes/{runId}` | Cancels the run, or removes its finished job, and destroys its record, scores and tiles. Tiles a client already cached are not recalled. |

```json
POST /soil-indexes
{
  "soil_index_type": "crea-index",
  "filter_id": "<uuid>",
  "file_id": "<file_id>",
  "label_field": "field_name",
  "config_id": "plugin:<pluginId>:<id>"
}
```

`soil_index_type` and `filter_id` are required, and there is **no default**: omitting the type is a `400`, not an implicit `crea-index`. Same rule as `statistics_type` — a run names the product it computes.

**Access.** The run id is the permission: anyone holding it may read and delete the run, with or without a token. A token at submission only decides which datasets the run may read. With `config_id` the run is **attached** to that plugin config item: submitting needs `write` on it, reading the run needs `read`, deleting it needs `write`, and deleting the config item destroys the run. Attaching never gates the run's scores and tiles, which stay readable by anyone holding the id.

This queue runs **one job at a time per node** (`SOIL_INDEXES_CONCURRENCY`), which is the reason it exists: an index run is long, and while it shared the `data-requests` queue every data request behind it waited.

**Sequence of operations**

1. Resolve the filter and build the aggregation units, creating the derived filter when `file_id` or `unit_raster_filter_id` is given, and write `derived_filter_id`, `unit_count` and `units[]`.
2. Generate the scores, and drop those whose year falls outside the filter's `min_sampling_date`/`max_sampling_date`, which are copied into `request`. The filter's other criteria are ignored (docs/adr/0058).
3. In one transaction: lock the job, and stop if it was cancelled; write the scores, numbered 1..n, into a fresh partition for the run; record the run as completed in `soil_index_runs`, with its bounds and detail zoom; attach the partition.
4. Mark the job complete, and enqueue `soil-index-tiles` for the run.

A failure is recorded in `soil_index_runs` too, with its message, so it can still be read after the job is gone. A cancelled run leaves nothing. Every score carries its own `soil_index_type`.

**Map tiles.** A completed run serves vector tiles straight from its partition (ADR 0043). None of these endpoints needs a token: the run id is the whole permission.

| Endpoint | Returns |
|---|---|
| `GET /soil-indexes/{runId}/tiles` | TileJSON 3.0.0, with `tiles` paths relative to the API base. Cached for 5 minutes. |
| `GET /soil-indexes/{runId}/tiles/{version}/{z}/{x}/{y}` | One gzipped MVT tile with one layer, `scores`, or `204` when nothing in it is drawn. Immutable. |
| `GET /soil-indexes/{runId}/scores/{scoreId}` | One score's `value`, `year` and `metadata`, for example for a hover tooltip. Immutable. |

From the run's **detail zoom** up, a tile's features are the scored geometries themselves, each with its score id as feature id. Below it, they are points, one per grid cell (1/64 of the tile) and year, at the centroid of the scores in it, with their mean as `value` plus `min`, `max` and `count`. The detail zoom is the first zoom at which no tile holds more than `TILES_AGGREGATION_MAX_VERTICES` vertices. It is fixed when the run is written. Tiles are cut on request unless `soil-index-tiles` has stored them, and at most `TILES_CONCURRENCY` tile queries run at once per node. Runs written before tiles existed have no `soil_index_runs` row and serve no tiles.

---

## `soil-index-tiles`

Pre-renders the heaviest tiles of one completed soil index run. Internal: enqueued by `soil-indexes`, never through `POST /jobs`, and nobody polls it. Until it finishes, every tile is still served, just cut on request.

**Sequence of operations**

1. Count the vertices in every tile of the run at every zoom, in one scan.
2. Render every tile above `TILES_PRERENDER_MIN_VERTICES`, lowest zooms first, at most `TILES_PRERENDER_MAX_TILES`. Above the cap it logs a warning, and the remaining tiles are cut on request.
3. Store them gzipped in a fresh `soil_index_tiles` partition for the run, each stamped with the tiling version, then attach it. An attached partition means pre-rendering is done.

Only tiles stamped with the current tiling version are served. After a bump, a run's stored tiles are cut on request until it is pre-rendered again.

Runs one job at a time per node.

---

## `bulk-delete`

Permanently removes a dataset and all of its soil data, cleaning up any features and spatial layers that are no longer referenced by other datasets.

**Trigger**
```json
POST /jobs
{
  "type": "bulk-delete",
  "dataset_id": "<dataset_id>"
}
```

**Sequence of operations**

1. Mark the dataset record as deleted via the dataset service.
2. Open a database transaction with a 5-minute statement timeout.
3. Delete the dataset's `dataset_layers` in chunks of 1 000 (`DatasetRows.deleteDatasetLayers`, shared with version reset and discard), their observations by cascade. A raster dataset's `raster_layers` go instead (`deleteRasterLayers`).
4. Commit the transaction.
5. For a vector dataset, queue `sweep-orphan-rows`, which deletes the `features` and `layers` no `dataset_layers` row references any more.

Chunked deletion keeps each statement under the statement timeout. The orphan sweep, rather than the purge, removes features and layers: it only removes those no remaining dataset references, so shared ones stay, and a load referencing one at the same moment fails a sweep batch (retried by the next run) rather than the whole purge.

---

## Dataset versions

Data is added to a PUBLISHED dataset through a **dataset version** (ADR 0077): a dataset row of its own, private and never PUBLISHED, loaded with the usual `file-to-db`, `bulk-load` and `raster-load` jobs by its own id. Three jobs act on a version as a whole. They aren't submitted through `POST /jobs`, which refuses their types, but by the version routes, all for data-admin and super-admin callers:

| Route | Job |
|---|---|
| `POST /datasets/{datasetId}/versions` | none: opens the version (201) |
| `POST /datasets/{datasetId}/versions/{versionId}/reset` | `version-reset` (202) |
| `DELETE /datasets/{datasetId}/versions/{versionId}` | `version-discard` (202) |
| `POST /datasets/{datasetId}/versions/{versionId}/publish` | `version-publish` (202) |

While a version has a job unfinished, its loads, file edits and the other version jobs return 409 (see **Dataset lock**). The admin listing shows a version on its dataset as `pending_version`, with its jobs and `publishing`.

---

## `version-reset`

Removes everything loaded into a version, so its files can be mapped and loaded again. This is how a loaded vector file of a version is corrected: observations don't record their source file, so one can't be removed on its own.

**Job data:** `{ "dataset_id": "<version id>" }`

**Sequence of operations**, in one transaction with a 5-minute statement timeout:

1. Delete the version's `dataset_layers` in chunks of 1 000 (`deleteDatasetLayers`), their observations by cascade, and its `raster_layers` (`deleteRasterLayers`).
2. Put its files back to PENDING and drop the raw tables of staged ones.
3. Put the version back to PENDING and clear its metadata rollup. The descriptive metadata copied from its dataset stays.
4. After commit, queue `sweep-orphan-rows`.

A timeout fails with `VERSION_TIMEOUT`, and nothing is removed.

---

## `version-discard`

Removes a version with its files and data. The route works like a bulk delete: it queues the job, then soft-deletes the version (ARCHIVED, `deleted_at` set). The version leaves the admin list at once, and a new version can be opened straight away, under the same name.

**Job data:** `{ "dataset_id": "<version id>", "previous_status": "<its status before the discard>" }`

**Sequence of operations**, in one transaction with a 5-minute statement timeout:

1. Find the version by its id, soft-deleted rows included. If it's gone already, there's nothing to do.
2. Delete the grants on the version's id.
3. Reset it as `version-reset` does, delete its dataset file mappings and soft-delete its files.
4. Hard-delete the version. Its slug history stays, so its id is never reused: the next version of the dataset gets a suffixed one.
5. After commit, queue `sweep-orphan-rows`.

**On failure** nothing is removed, and the version is put back with its previous status, so it shows again with its error and can be discarded again. When a new version of the dataset was opened in the meantime it can't be put back: it stays soft-deleted, and the next `sweep-orphan-rows` queues its discard again.

---

## `version-publish`

Publishes a version into its dataset. The dataset keeps its id, slug and grants unless the settings replace them, and its readers see its current data until the job commits.

**Request body** (all optional): `visibility` (`public` | `private`), `entitlements` (the same map as `PUT /datasets/{datasetId}/entitlements`, replacing the dataset's grants), `delete_source_files`. Settings left out keep the dataset's.

**Job data:** `{ "dataset_id": "<dataset id>", "version_id": "<version id>", …settings }`

Refused with 409 unless the dataset is PUBLISHED and the version LOADED with no file left to load: a vector file not LOADED, or a raster file waiting with a band mapped. Also refused while the version holds another data type than the dataset (point, polygonal or raster), read from one feature or raster layer of each rather than from `gis_datatype`, which the soil-data step saves on a version too.

**Sequence of operations**, in one transaction with a 5-minute statement timeout (to be set from production measurements):

1. A version `dataset_layers` row the dataset already has, on (feature, layer, soil property), adds its observations to the dataset's row, skipping identical ones as a load does, and is deleted. The rest of the version's `dataset_layers`, its `raster_layers` and its `dataset_file_mappings` are re-pointed to the dataset.
2. Delete the grants on the version's id, and replace the dataset's if `entitlements` was sent.
3. The dataset takes `visibility` if sent, the version's `version_number`, `data_updated_at = now()`, and the version's cleaning reports added to its own.
4. Hard-delete the version. Its slug history stays.
5. Recompute the dataset's metadata from its rows, and keep it PUBLISHED.
6. After commit: refresh the DAI statistics for a vector dataset, invalidate cached queries, and delete the version's uploads if `delete_source_files` was set (a raster file's original upload only; the converted copy is its layers' data).

**On failure** nothing is published: the version stays LOADED and can be published again. The job's error is shown on the version, not on the dataset (`GET /errors/datasets` keys a `version-publish` failure by `version_id`). A timeout fails with `VERSION_PUBLISH_TIMEOUT`, and a version holding another data type than the dataset with `VERSION_DATA_TYPES_MIXED`: refused before the transaction, or by the metadata rollup when a failed load left the version holding two.

---

## `sweep-orphan-rows`

Deletes the `features` and `layers` no `dataset_layers` row references any more, which a bulk delete, a `version-reset` or a `version-discard` leaves behind. Scheduled daily at 01:00, and queued after each of those jobs.

**Sequence of operations**

1. Queue the discard again of each dataset version a failed discard left soft-deleted, unless one is already queued or running. It reuses the last discard's job data.
2. Delete unreferenced `features`, then `layers`, 1 000 per statement, each in its own transaction, skipping rows another transaction has locked.

A load that has just referenced a row in a batch makes that batch fail its foreign key check. The sweep then stops, and the next run retries. Licences aren't swept: they're managed on their own and named by `datasets.licenses`.

---

## `notification-email`

Sends Notification Emails. The queue has two kinds of job, both holding the Email Event and the values for its placeholders:

- **An Email Event for the Admin Recipients**, with no address. The worker makes one job of the other kind for each Admin Recipient that chose the event. It makes none, and is done, while the main switch is off or the deployment can't send email.
- **One email to one address.** So a bad address neither stops nor repeats anyone else's email.

A job holds no finished text, so an email that waits a day still goes out with the Email Template of that moment. Queued by the platform only: `POST /jobs` refuses it, and `GET /jobs` and `GET /jobs/{jobId}` don't show it, since the job holds the recipient's address.

**What sends an Email Event to the Admin Recipients** (`adminEmailEvents.ts`)

| Email Event | When |
| --- | --- |
| Load finished | A `bulk-load` or `raster-load` that had a file to load ended well, so its dataset is LOADED. One with nothing to load, such as a raster load that only removes layers, sends nothing. |
| Load failed | A `bulk-load` or `raster-load` failed for good, see [`failed-loads`](#failed-loads). |
| User Request arrived | A user request of any of the four kinds was made. The email never says who made it or what they wrote. |

A load sends at most one Email Event, when it ends: an Interruption that earns another Attempt (ADR 0079) sends nothing. Nor does a load that was cancelled.

**What sends an email to the person it is about** (`userEmailEvents.ts`)

| Email Event | When |
| --- | --- |
| Access Request decided | An admin decided datasets of an access request: one email per call, with each dataset, its outcome and the admin's message. |
| User Request closed | An admin closed a request of any other kind. It has the admin's message. |

A withdrawal sends nothing. No email has the requester's own text.

There is one person to write to, so the email's own job is queued at once, but only if the deployment can send email, the main switch and the event's switch are on, and the person hasn't turned these emails off.

An action queues its job in the transaction that saves it (`sendToEmailQueue`), unlike the other jobs, so an action that isn't saved leaves no job, and one that is saved can't lose its job on the way. A failed email never undoes the action, nor a load.

**Sequence of operations, for one email**

1. Stop for good if the deployment can't send email, which takes both `SMTP_HOST` and `APP_BASE_URL` (see [environment configuration](environment-configuration.md#email)).
2. Stop, with the job done, if emails were turned off since it was queued: the main switch or the event's switch is off, or the address is an Admin Recipient's that no longer gets the event. The log says so.
3. For an email about a person's own request, stop here if that person has turned these emails off (`notification_emails` in `PATCH /me/preferences`). The job counts as done, and the log says why nothing was sent. An Admin Recipient's emails skip this step.
4. Take the event's Email Template: the one saved in the email settings, else the default, a file in `backend/src/assets/email-templates/`. Fill it in with the job's values, which are plain text and are escaped in the body.
5. Put the body in the Email Layout, with the logo and primary colour of Look and Feel as they are now. The logo is attached. One that is neither PNG nor JPEG is left out, and the header shows the colour alone.
6. Send it over SMTP.

**On failure**
- A temporary failure, such as a refused connection or a 4xx answer, is retried up to 29 times: after one to two minutes at first, then with longer waits, up to an hour. That is about a day in all. This is more than ADR 0079 allows the other queues, because the same email goes through once the mail server is back.
- A 5xx answer is final, with no retry. That includes `535` (wrong sign-in), because trying for a day with a wrong password can get a deployment blocked by its mail server.

Delivery is at least once: if the backend stops after the mail server took an email but before the job was marked done, the email goes out again. If it stops just after making the jobs of one Email Event, everyone gets that email twice.

Logs are the only record. Each email sent, retried, given up on or turned off, by an admin or by its recipient, is logged with its Email Event, the job id and the masked address (`j•••@example.com`), and each Email Event for the Admin Recipients with how many emails it made. An email to a person that is never queued, because it can't be sent or was already turned off, is logged with the reason and no job id.

---

## `failed-loads`

Queues the Load failed email of a `bulk-load` or `raster-load`. It is those queues' dead letter queue: pg-boss copies a load there in the same statement that fails it for good, whatever ended it. That includes a load whose last Attempt was interrupted, such as one that runs out of memory every time, which ends without running our code. Queued by pg-boss only, and `/jobs` doesn't show it.

The email's reason is the message of the error that the load recorded, as the Admin Portal shows it, without the raw detail. A load whose last Attempt was interrupted has no recorded error, and the email says that it was interrupted. A failure to queue the email is retried twice, and keeps the reason.
