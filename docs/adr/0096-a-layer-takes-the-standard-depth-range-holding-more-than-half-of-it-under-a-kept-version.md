# A Layer takes the Standard Depth Range holding more than half of it, under a kept version

**Status:** Accepted — replaces the midpoint rule for Standard Depth Ranges, amends ADR 0058

Standard Depth Ranges were the seven GlobalSoilMap ranges (0–5, 5–15, 15–30, 30–60, 60–100, 100–200, 200+ cm), a constant in code, and a Layer belonged to the one holding its depth midpoint. Most of the data is topsoil composites (0–10, 0–15, 0–20, 0–30 cm), which that rule spread over three ranges: a 0–30 cm composite was reported at 15–30. Changing the ranges meant a release, and would have changed the meaning of every saved Filter.

The ranges are now a **Depth Range Set**: edges in cm, kept in `depth_range_sets`, one of them active. The starting set is `{0,30,100,200}`: 0–30, 30–100, 100–200 and 200+ cm. The old ranges roll up exactly into these. Under a set, a Layer or Raster Layer takes at most one range:

1. the range holding more than half of its depth interval;
2. otherwise, if its midpoint is on an edge, the range below that edge;
3. otherwise none, and it is treated like a Layer with no depth.

A Layer with zero thickness takes the range holding its depth. So 0–30 is in 0–30, 0–60 in 30–100, 80–120 in 100–200, and 0–300 in none.

- **Worked out at query time, stored nowhere.** A range is worked out when a query runs, from the edges of the set it uses, by one module (`standardDepthRange.ts`) that gives the rule in TypeScript and in SQL. No Layer carries a range, so making another set active is one insert and needs no lock or recalculation.
- **Sets are kept.** A Filter with `depth_ranges` stores the id of the set it was made with (the active one when none is given), checked when the Filter is written. Every consumer then works out ranges under that set, active or not, so a saved Filter, saved search or map link never changes meaning. A Filter without `depth_ranges` depends on no set, and where it still shows ranges it uses the active one. A Data Request records the set it grouped by, and a staged File's Reference values use the set active at staging. Since Filters name a set from inside jsonb, where no foreign key can protect it, triggers refuse deleting a set or changing its id or edges.
- **One effective range** (amends ADR 0058). A DatasetLayer whose Layer recorded no depth takes the range of its Dataset's `soil_depth`, in matching and in grouping alike. ADR 0058 kept recorded depths for grouping; with one range per Layer, grouping and matching now agree. A Layer that has a depth but no range (step 3) stays without one, so no range is made up for a sample that has a depth.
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

Another 22,178 have no depth.

## Considered options

- **The midpoint rule over the new ranges.** It gives the same range for everything but the spread Layers of step 3, and places those anyway: a 0–300 cm sample would be reported at 100–200. The new rule leaves those 0.03% without a range instead of making one up.
- **Every range a Layer overlaps,** as `min_depth`/`max_depth` criteria match. Rejected for ranges: a Layer would count in several ranges, and statistics would count its Observations twice.
- **A stored range per Layer,** with a trigger and a job to work it out again when the set changes. Rejected: every change rewrites 7.6M rows under a lock, and a saved Filter on an older set would need a column per set. The expression index gives the planner statistics on the midpoint, which was the main gain a stored column would have brought.
- **One set that super-admins edit.** Rejected: every saved Filter and saved search would change meaning with each edit.
- **A check in `ingestRaster` for Band depths a `smallint` can't hold.** Dropped: the Raster Load's 5,000 cm check already refuses them first, with an error naming the Band.

## Consequences

- **The topsoil split is gone.** 0–5 and 15–30 cm can no longer be told apart. Properties that change a lot with depth, such as organic carbon, get wider spreads in 0–30, in statistics, outlier fences and the choice of reference map. Since several maps now share one range (SoilGrids 0–5, 5–15 and 15–30 are all in 0–30), reference maps are ranked by how much of the sample's depth they cover before resolution; ADR 0093 is amended when that ships.
- **Data Requests with `depth_ranges: standard` give 4 buckets instead of 7,** and a vector record of `/data-filters/{filterId}/layers` lists the range each matched Layer takes, not every range it overlaps. These and the Filter criterion switch to the new rule in one release, so plugins never see two rules at once.
- **The range test runs per row at query time.** Its first line (twice the midpoint inside twice the range) can use the index; the rest only removes step-3 Layers. Edges are written into the SQL as numbers, after a check that each is a whole number, so Postgres plans with the real values.
- **A read loads its Filter's set once.** A missing set is a server error, never a depth criterion silently dropped.
- **Making another set active bumps the query cache epoch,** because responses for Filters without `depth_ranges` show the active set's ranges.
