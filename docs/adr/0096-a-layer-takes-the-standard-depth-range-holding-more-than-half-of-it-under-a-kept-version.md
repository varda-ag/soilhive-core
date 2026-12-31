# A Layer takes the Standard Depth Range holding more than half of it, under a kept version

**Status:** Accepted — replaces the midpoint rule for Standard Depth Ranges, amends ADR 0058

Standard Depth Ranges were the seven GlobalSoilMap ranges (0–5, 5–15, 15–30, 30–60, 60–100, 100–200, 200+ cm), a constant in code, and a Layer belonged to the one holding its depth midpoint. Most of the data is topsoil composites (0–10, 0–15, 0–20, 0–30 cm), which that rule spread over three ranges: a 0–30 cm composite was reported at 15–30. Changing the ranges meant a release, and would have changed the meaning of every saved Filter.

The ranges are now a **Depth Range Set**: edges in cm, kept in `depth_range_sets`, one of them active. The starting set is `{0,30,100,200}`: 0–30, 30–100, 100–200 and 200+ cm. The old ranges roll up exactly into these. Under a set, a Layer or Raster Layer takes at most one range:

1. the range holding more than half of its depth interval;
2. otherwise, if its midpoint is on an edge, the range below that edge;
3. otherwise none: a spread Layer.

A Layer with zero thickness takes the range holding its depth. So 0–30 is in 0–30, 0–60 in 30–100, 80–120 in 100–200, and 0–300 in none.

- **Worked out at query time, stored nowhere.** A range is worked out when a query runs, from the edges of the set it uses, by one module (`standardDepthRange.ts`) that gives the rule in TypeScript and in SQL. No Layer carries a range, so making another set active is one insert and needs no lock or recalculation.
- **A Filter stores no set.** Whether a Layer takes a range depends only on that range's start and end, never on the other edges of its set, so a Filter's `depth_ranges` match the same Layers under any set. A Filter's `null` means **no recorded depth**: a depth bound missing on the Layer and on its Dataset, so it needs no set either. A saved Filter, saved search or map link therefore never changes meaning. When written, each range must be a range of some kept set, the active one or an older one. Ranges shown in responses (coverage, `/layers`) always use the active set; GET /soil-data rows carry none. A Data Request groups by the set active when it runs, and its rows carry `depth_start` and `depth_end`. A staged File's Reference values use the set active at staging.
- **Sets are kept.** A Filter may hold the ranges of an older set, and outlier runs and Reference values name a set by id, where no foreign key protects it. So triggers refuse deleting a set or changing its id or edges.
- **One effective range** (amends ADR 0058). A DatasetLayer takes the range of its effective depths: each bound the Layer's, or its Dataset's `soil_depth` bound when the Layer recorded none, as `min_depth`/`max_depth` criteria already read them. This holds in matching and in grouping alike. Bounds that cross (a Layer from 50 cm in a 0–30 cm Dataset) take no range. ADR 0058 kept recorded depths for grouping; with one range per Layer, grouping and matching now agree. A Layer that has a depth but no range (step 3) stays without one, so no range is made up for a sample that has a depth. A Filter can't pick it: it takes no range, and it has a depth, so a Filter's `null` doesn't match it.
- **Old criteria keep working.** `min_depth`/`max_depth` still match by overlap. A Filter can't have both those and `depth_ranges`. Soil Index Runs ignore `depth_ranges` like their other criteria (ADR 0058, Soil Index scores).
- **Old Data Request results stay as they are.** Their rows carry `depth_start` and `depth_end`, so they describe themselves.
- **Depths are `smallint`** in `layers` and `raster_layers`. The GiST index on the depth range is dropped. An expression index on `min_depth::int + max_depth::int` (twice the midpoint) serves the range test, and a partial index serves Layers with no depth. Cleaning turns a depth above 32,767 cm into `NULL` and records it as an `out_of_bounds` cell deletion, as it does a negative depth. A raster Band needs no such step: the Raster Load already refuses Band depths above 5,000 cm.

From production, Observations per range under the starting set:

| Range | Observations | Share |
|---|---|---|
| 0–30 | 3,558,562 | 46.4% |
| 30–100 | 2,821,916 | 36.8% |
| 100–200 | 1,148,348 | 15.0% |
| 200+ | 138,778 | 1.8% |
| none (spread over ranges) | 1,933 | 0.03% |

Another 22,178 have no depth. A Filter's `depth_ranges` pick no spread Observation; `min_depth`/`max_depth` still do, by overlap.

## Considered options

- **The midpoint rule over the new ranges.** It gives the same range for everything but the spread Layers of step 3, and places those anyway: a 0–300 cm sample would be reported at 100–200. The new rule leaves those 0.03% without a range instead of making one up.
- **Every range a Layer overlaps,** as `min_depth`/`max_depth` criteria match. Rejected for ranges: a Layer would count in several ranges, and statistics would count its Observations twice.
- **A stored range per Layer,** with a trigger and a job to work it out again when the set changes. Rejected: every change rewrites 7.6M rows under a lock, and a saved Filter on an older set would need a column per set. The expression index gives the planner statistics on the midpoint, which was the main gain a stored column would have brought.
- **One set that super-admins edit.** Rejected: every saved Filter and saved search would change meaning with each edit.
- **A Filter stores its set's id, and `null` means "no range or no depth" under that set.** Spread Layers could be picked through `null`, but a Filter would carry a set id, every read would load that set, and responses would label under the Filter's set rather than the active one. Rejected: the only reason for the id is `null`, and 0.03% of Observations doesn't justify it.
- **`null` means "no range or no depth" under the active set.** Rejected: a saved search with `null` would quietly change meaning after the ranges change.
- **A check in `ingestRaster` for Band depths a `smallint` can't hold.** Dropped: the Raster Load's 5,000 cm check already refuses them first, with an error naming the Band.

## Consequences

- **The topsoil split is gone.** 0–5 and 15–30 cm can no longer be told apart. Properties that change a lot with depth, such as organic carbon, get wider spreads in 0–30, in statistics, outlier fences and the choice of reference map. Since several maps now share one range (SoilGrids 0–5, 5–15 and 15–30 are all in 0–30), reference maps are ranked by how much of the sample's depth they cover before resolution; ADR 0093 is amended when that ships.
- **Data Requests with `depth_ranges: standard` give 4 buckets instead of 7,** and a vector record of `/data-filters/{filterId}/layers` lists the range each matched Layer takes, not every range it overlaps. These and the Filter criterion switch to the new rule in one release, so plugins never see two rules at once.
- **The range test runs per row at query time.** Its first line (twice the midpoint inside twice the range) can use the index; the rest only removes step-3 Layers. Edges are written into the SQL as numbers, after a check that each is a whole number, so Postgres plans with the real values.
- **Matching a Filter needs no set,** so a read loads none. Only labels load the active set.
- **Spread Layers can't be picked by `depth_ranges`.** A Filter with `depth_ranges` leaves out the 0.03% of Observations that take no range; a Filter with `min_depth`/`max_depth`, or with no depth criteria, shows them.
- **Making another set active bumps the query cache epoch,** because coverage and `/layers` label ranges under the active set.
