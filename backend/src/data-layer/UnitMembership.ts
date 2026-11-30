/**
 * Which Aggregation Unit an item belongs to — a Feature, a stored score, or a mock score's source
 * row — decided in one place (docs/adr/0083).
 *
 * Every Run that places items in its Units goes through here rather than joining the subdivision
 * pieces itself, so a rule about membership is written once and every Statistics Type and Soil Index
 * Type follows it. Three rules exist:
 *  - every Unit the item meets: Units from a File or from the Filter's own geometries may overlap,
 *    and a Feature in two fields belongs to both;
 *  - exactly one Unit, the lowest unit_id it meets: for a score that must be stored once whatever
 *    it overlaps;
 *  - exactly one Unit, for Units that split the AOI: a polygon goes to the Unit it overlaps most,
 *    and anything else, or a tie, to the Unit with the lowest rank.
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

/**
 * Units that split the AOI, each with its rank: of two Units an item meets equally, the lower rank
 * takes it. A Raster Filter Unit's rank is its pixel value.
 */
export type UnitRanks = ReadonlyMap<string, number>;

/** The ranks as the two query parameters `unitRanksSql` reads: unit ids, then their ranks. */
export const unitRanksParams = (ranks: UnitRanks): [string[], number[]] => [[...ranks.keys()], [...ranks.values()]];

/** The ranks as a FROM item of (unit_id, rank) rows, from the two parameters of `unitRanksParams`. */
export const unitRanksSql = (unitIdsParam: string, ranksParam: string): string =>
  `(SELECT unit_id, rank FROM unnest(${unitIdsParam}::uuid[], ${ranksParam}::float8[]) AS ranked(unit_id, rank))`;

/**
 * Which rule places the items:
 *  - 'every': every Unit the item meets;
 *  - 'lowest-unit-id': exactly one, the lowest unit_id it meets;
 *  - `{ ranks }`: exactly one, for Units that split the AOI. `ranks` is `unitRanksSql(...)`.
 */
export type MembershipRule = 'every' | 'lowest-unit-id' | { ranks: string };

export interface UnitMembershipInput {
  /** The items, as a FROM item with its alias: `sst_scores s`. */
  items: string;
  /** The item's id, on that alias: `s.score_id`. */
  itemId: string;
  /** The item's geometry, on that alias: `s.pt`. */
  itemGeom: string;
  /** A relation of (unit_id, geom) pieces: a CTE's name, or `(${unitPiecesSql(...)})`. */
  pieces: string;
  rule: MembershipRule;
}

/**
 * A SELECT of (unit_id, item_id) rows, ready to follow an INSERT or to be read as it is. The rules
 * that keep one Unit per item return the rows ordered by item.
 *
 * DISTINCT is mandatory in every form: an item meets several pieces of the same Unit wherever it
 * crosses or touches a seam between them, which would otherwise repeat it.
 */
export const unitMembershipSql = ({ items, itemId, itemGeom, pieces, rule }: UnitMembershipInput): string => {
  if (rule === 'every') {
    return `SELECT DISTINCT piece.unit_id, ${itemId} AS item_id
       FROM ${items}
       JOIN ${pieces} piece ON ST_Intersects(${itemGeom}, piece.geom)`;
  }
  if (rule === 'lowest-unit-id') {
    return `SELECT DISTINCT ON (${itemId}) piece.unit_id, ${itemId} AS item_id
       FROM ${items}
       JOIN ${pieces} piece ON ST_Intersects(${itemGeom}, piece.geom)
       ORDER BY ${itemId}, piece.unit_id`;
  }
  // Overlaps are measured only for a polygon that meets more than one Unit: most meet one, and need
  // no ST_Intersection. A point, a line, or a polygon that only touches a Unit's edge has no
  // overlap with it, so the rank decides. Areas are in square degrees: they only compare the
  // pieces of one item, which lie close together.
  return `SELECT DISTINCT ON (met.item_id) met.unit_id, met.item_id
       FROM (
         SELECT touch.unit_id, touch.item_id,
                sum(CASE WHEN touch.several_units AND ST_Dimension(touch.item_geom) = 2
                         THEN ST_Area(ST_Intersection(touch.item_geom, touch.piece_geom)) END) AS overlap
         FROM (
           SELECT piece.unit_id, ${itemId} AS item_id, ${itemGeom} AS item_geom, piece.geom AS piece_geom,
                  min(piece.unit_id::text) OVER item <> max(piece.unit_id::text) OVER item AS several_units
           FROM ${items}
           JOIN ${pieces} piece ON ST_Intersects(${itemGeom}, piece.geom)
           WINDOW item AS (PARTITION BY ${itemId})
         ) touch
         GROUP BY touch.unit_id, touch.item_id
       ) met
       LEFT JOIN ${rule.ranks} ranked ON ranked.unit_id = met.unit_id
       ORDER BY met.item_id, met.overlap DESC NULLS LAST, ranked.rank NULLS LAST, met.unit_id`;
};
