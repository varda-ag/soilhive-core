/**
 * The vocabulary shared by every kind of Run, whichever queue executes it.
 *
 * An Aggregation Unit is resolved identically for a Data Request and for a Soil Index — same
 * Filter, same optional source file, same cap — so it belongs to neither queue's module.
 */

/** An Aggregation Unit: one UserGeometry, plus how to recognise it. */
export interface AggregationUnit {
  unit_id: string;
  /** Value of `label_field` for the source row, when given. */
  label: string | null;
  /** Source rows that resolved to this unit — several when the file repeats a geometry. */
  record_ids: number[];
  /** Rounded to 3 decimals, as everywhere in this output. */
  area_m2: number | null;
  /**
   * True when raster filters applied: the unit's geometry and area are unchanged by
   * them, so the effective area the statistics cover is smaller than `area_m2`.
   */
  raster_filtered: boolean;
  /**
   * The Raster Filter this unit is one pixel value of (`unit_raster_filter_id`, docs/adr/0086); null
   * for Units from a File or from the Filter's own geometries. Absent from Runs resolved before it.
   */
  raster_filter_id: string | null;
  /** The pixel value whose pixels inside the AOI make up this unit; `label` is that value's label at Run time. */
  pixel_value: number | null;
  /**
   * Size in metres of the pixels this unit was made from: the finest level of the Raster Filter that
   * stays under `MAX_RASTER_UNIT_PIXELS` over the AOI's bounding box, so a larger or more spread-out
   * AOI gives a coarser unit.
   */
  raster_resolution_m: number | null;
}
