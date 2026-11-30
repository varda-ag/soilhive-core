/**
 * Which Aggregation Unit an item belongs to — a Feature, a stored score, or a mock score's source
 * row — decided in one place (docs/adr/0083).
 *
 * Every Run that places items in its Units goes through here rather than joining the subdivision
 * pieces itself, so a rule about membership is written once and every Statistics Type and Soil Index
 * Type follows it. Two rules exist:
 *  - every Unit the item meets: Units from a File or from the Filter's own geometries may overlap,
 *    and a Feature in two fields belongs to both;
 *  - exactly one Unit: for Units that split the AOI, and for a score that must be stored once
 *    whatever it overlaps. Ties go to the lowest unit_id.
 */

/**
 * The Units' subdivision pieces (docs/adr/0048) as rows of (unit_id, geom), for a FROM item or a
 * CTE body. Pieces rather than whole Units: a piece has at most 64 vertices, where a Unit may have
 * millions.
 */
export const unitPiecesSql = (unitIdsParam: string): string =>
  `SELECT ugs.user_geometry_id AS unit_id, ugs.geom
   FROM ${process.env.POSTGRES_SCHEMA}.user_geometry_subdivisions ugs
   WHERE ugs.user_geometry_id = ANY(${unitIdsParam}::uuid[])`;

export interface UnitMembershipInput {
  /** The items, as a FROM item with its alias: `sst_scores s`. */
  items: string;
  /** The item's id, on that alias: `s.score_id`. */
  itemId: string;
  /** The item's geometry, on that alias: `s.pt`. */
  itemGeom: string;
  /** A relation of (unit_id, geom) pieces: a CTE's name, or `(${unitPiecesSql(...)})`. */
  pieces: string;
  /** Exactly one Unit per item when true; every Unit it meets when false. */
  oneUnitPerItem: boolean;
}

/**
 * A SELECT of (unit_id, item_id) rows, ready to follow an INSERT or to be read as it is.
 *
 * DISTINCT is mandatory in both forms: an item meets several pieces of the same Unit wherever it
 * crosses or touches a seam between them, which would otherwise repeat it.
 */
export const unitMembershipSql = ({ items, itemId, itemGeom, pieces, oneUnitPerItem }: UnitMembershipInput): string =>
  oneUnitPerItem
    ? `SELECT DISTINCT ON (${itemId}) piece.unit_id, ${itemId} AS item_id
       FROM ${items}
       JOIN ${pieces} piece ON ST_Intersects(${itemGeom}, piece.geom)
       ORDER BY ${itemId}, piece.unit_id`
    : `SELECT DISTINCT piece.unit_id, ${itemId} AS item_id
       FROM ${items}
       JOIN ${pieces} piece ON ST_Intersects(${itemGeom}, piece.geom)`;
