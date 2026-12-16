import { DataCleaningConfig } from '../interfaces/DataMapping';
import { RowDeleteReason, CellDeleteReason, CellModifyReason } from '../interfaces/CleaningReport';
import { DetectableFields } from '../types/DataMapping';
import { GISDataType, UnitConversionType } from '../types/data';
import { formulaToSql, formulaType, parseFormula, type FormulaBinding, type FormulaNode } from '../utils/conversionFormula';
import { log } from '../utils/logger';
import { getRawTableName } from '../utils/utils';
import { OUTSIDE_LOD_VALUE } from '../constants/constants';
import { buildClassLookup, hasClasses } from '../utils/soilPropertyClasses';

interface CleaningCteBundle {
  /**
   * Columns exposed by `cleaning_result`:
   *   record_id, geom (WKB), sampling_date, horizon, license,
   *   min_depth (int|null), max_depth (int|null),
   *   {p}_cleaned (numeric|null)              — cleaned value after all cell rules incl. dedup
   *   cell_delete_reasons (jsonb|null)        — {"prop": CellDeleteReason, ...}; null when empty
   *   cell_modify_reasons (jsonb|null)        — {"prop": ["unit_converted"|"value_rounded"|"label_resolved", ...], "depth": ["depth_rounded"]}; null when empty
   *   row_delete_reason (text|null)           — from row-level checks; null on surviving rows
   *   final_row_delete_reason (text|null)     — null = row survives; string = deletion reason
   */
  cte: string;
  values: unknown[];
  propertyCols: string[];
}

const NUMERIC_RE = `'^-?[0-9]+(\\.[0-9]+)?$'`;

/**
 * The column's conversion formula as a tree: null when there is none (the value is kept as it is),
 * 'unparsable' when the stored text is outside the formula grammar or the conversion is COMPLEX or CONDITIONAL
 *  with no formula yet. The vocabulary sync never writes
 * such a formula, so one here is a stale row: its cells are reported as not convertible rather than
 * failing the whole query.
 */
function parseCleaningFormula(
  text: string | null | undefined,
  type: UnitConversionType | undefined,
  prop: string,
): FormulaNode | 'unparsable' | null {
  const trimmed = text?.trim();
  if (!trimmed) {
    if (type !== UnitConversionType.COMPLEX && type !== UnitConversionType.CONDITIONAL) return null;
    log.error('Unit conversion has no formula yet — its values are reported as not convertible', {
      column: prop,
      conversion_type: type,
    });
    return 'unparsable';
  }
  try {
    return parseFormula(trimmed);
  } catch (error) {
    log.error('Unit conversion formula could not be parsed — its values are reported as not convertible', {
      column: prop,
      formula: trimmed,
      error: error instanceof Error ? error.message : String(error),
    });
    return 'unparsable';
  }
}

export function buildCleaningCte(config: DataCleaningConfig, fileId: string): CleaningCteBundle {
  const schema = process.env.POSTGRES_SCHEMA;
  const table = `${schema}.${getRawTableName(fileId)}`;
  const props = Object.entries(config.property_cols);
  const meta = config.metadata_cols;
  const values: unknown[] = [];
  const p = (val: unknown) => {
    values.push(val);
    return `$${values.length}`;
  };

  const metaCol = (field: DetectableFields): string | null => meta[field] ?? null;

  const depthCol = metaCol(DetectableFields.DEPTH);
  const minDepthCol = metaCol(DetectableFields.MIN_DEPTH);
  const maxDepthCol = metaCol(DetectableFields.MAX_DEPTH);

  const splitDepth = (part: 1 | 2, srcCol: string) =>
    `NULLIF(regexp_replace(split_part(raw.${srcCol}::text, '-', ${part}), '[^0-9.]', '', 'g'), '')::numeric`;

  const minDepthRaw = minDepthCol ? `(raw.${minDepthCol})::numeric` : depthCol ? splitDepth(1, depthCol) : 'NULL::numeric';

  const maxDepthRaw = maxDepthCol ? `(raw.${maxDepthCol})::numeric` : depthCol ? splitDepth(2, depthCol) : 'NULL::numeric';

  const cleanDepth = (raw: string) =>
    `CASE
      WHEN (${raw}) IS NULL                THEN NULL
      WHEN (${raw}) = ${OUTSIDE_LOD_VALUE} THEN NULL
      WHEN (${raw}) < 0                    THEN NULL
      ELSE ROUND(${raw})::integer
    END`;

  const depthWasRounded = (raw: string) =>
    `((${raw}) IS NOT NULL AND (${raw}) != ${OUTSIDE_LOD_VALUE} AND (${raw}) >= 0 AND (${raw}) != ROUND(${raw}))`;

  const depthWasNeg = (raw: string) => `((${raw}) IS NOT NULL AND (${raw}) != ${OUTSIDE_LOD_VALUE} AND (${raw}) < 0)`;

  // Per-cell rules: non-numeric, sentinel, negative, zero, out-of-range.

  // Data type of one geometry; NULL for NULL geometries and unsupported types
  // (LineString, MultiPoint, ...) — those never compete for the dominant type.
  const dataTypeExpr = `CASE
      WHEN ST_GeometryType(raw.geometry) = 'ST_Point' THEN '${GISDataType.POINT}'
      WHEN ST_GeometryType(raw.geometry) IN ('ST_Polygon', 'ST_MultiPolygon') THEN '${GISDataType.POLYGONAL}'
    END`;

  const c1: string[] = ['raw.record_id', 'raw.geometry AS geom', `${dataTypeExpr} AS _data_type`];

  const sdCol = metaCol(DetectableFields.SAMPLING_DATE);
  c1.push(sdCol ? `raw.${sdCol}::text AS sampling_date` : 'NULL::text AS sampling_date');

  const hzCol = metaCol(DetectableFields.HORIZON);
  c1.push(hzCol ? `raw.${hzCol}::text AS horizon` : 'NULL::text AS horizon');

  const licCol = metaCol(DetectableFields.LICENSE);
  c1.push(licCol ? `raw.${licCol}::text AS license` : 'NULL::text AS license');

  c1.push(`${cleanDepth(minDepthRaw)} AS min_depth`);
  c1.push(`${cleanDepth(maxDepthRaw)} AS max_depth`);
  c1.push(`${depthWasRounded(minDepthRaw)} AS min_depth_rounded`);
  c1.push(`${depthWasRounded(maxDepthRaw)} AS max_depth_rounded`);
  c1.push(`${depthWasNeg(minDepthRaw)} AS min_depth_was_negative`);
  c1.push(`${depthWasNeg(maxDepthRaw)} AS max_depth_was_negative`);
  c1.push(
    depthCol
      ? `(raw.${depthCol} IS NOT NULL AND array_length(string_to_array(raw.${depthCol}::text, '-'), 1) != 2) AS depth_format_invalid`
      : 'FALSE AS depth_format_invalid',
  );

  const isPercentUnit = (u: string | null | undefined) => !!u && ['%', '%v', '%w'].includes(u);

  // `{metadata:depth}`: the Layer's thickness in cm, from the cleaned depths. NULL when either is
  // missing or the interval is not valid (that row is deleted as invalid_depth_interval anyway).
  const layerThickness = `(CASE
      WHEN (${cleanDepth(maxDepthRaw)}) > (${cleanDepth(minDepthRaw)})
      THEN ((${cleanDepth(maxDepthRaw)}) - (${cleanDepth(minDepthRaw)}))::numeric
    END)`;
  // `{metadata:area}`: a polygon's area in m², measured on the sphere. NULL for points, and for a
  // polygon outside lon/lat bounds, whose cast to geography would raise (that row is deleted as
  // invalid_coordinates anyway).
  const polygonArea = `(CASE
      WHEN ST_GeometryType(raw.geometry) IN ('ST_Polygon', 'ST_MultiPolygon')
       AND ST_XMin(raw.geometry) >= -180 AND ST_XMax(raw.geometry) <= 180
       AND ST_YMin(raw.geometry) >= -90 AND ST_YMax(raw.geometry) <= 90
      THEN ST_Area(raw.geometry::geography)::numeric
    END)`;

  for (const [prop, cfg] of props) {
    const rawText = `raw.${prop}::text`;
    const rawNum = `(raw.${prop})::numeric`;

    // Categorical property: the value must resolve to one of the property's classes, given as a
    // code ("8", "8.000") or a label or alias ("Silty Loam"), matched case- and spacing-
    // insensitively. Codes are not measurements, so none of the numeric rules below apply —
    // conversion, range, zero or negative — and anything else is an unknown class.
    if (hasClasses(cfg.classes)) {
      const lookup = `${p(JSON.stringify(buildClassLookup(cfg.classes)))}::jsonb`;
      // Normalized as normalizeClassLabel does, which built the lookup: whitespace runs collapsed to
      // one space, then trimmed. btrim alone strips only spaces, and Postgres' \s doesn't match a
      // no-break space, so tabs, line breaks and no-break spaces are collapsed explicitly first.
      // Done before the numeric check, so a padded code (" 8.000 ", "8\r") is still read as a number.
      const trimmed = `btrim(regexp_replace(${rawText}, '[\\s\\u00a0]+', ' ', 'g'))`;
      const isNumericRaw = `${trimmed} ~ ${NUMERIC_RE}`;
      const trimmedNum = `(${trimmed})::numeric`;
      // trim_scale so "8.000" looks up "8", while "1.5" stays "1.5" and matches no code. Cast only
      // inside the CASE, which guarantees it never sees non-numeric text.
      const lookupKey = `CASE WHEN ${isNumericRaw} THEN trim_scale(${trimmedNum})::text ELSE lower(${trimmed}) END`;
      const classCode = `(${lookup} ->> (${lookupKey}))::numeric`;
      const isMissing = `(raw.${prop} IS NULL OR ${trimmed} = '')`;
      const isSentinel = `(CASE WHEN ${isNumericRaw} THEN ${trimmedNum} END) = ${OUTSIDE_LOD_VALUE}`;

      c1.push(`
      CASE
        WHEN ${isMissing}  THEN NULL
        WHEN ${isSentinel} THEN NULL
        ELSE ${classCode}
      END AS ${prop}_cleaned`);

      c1.push(`
      CASE
        WHEN ${isMissing}            THEN NULL
        WHEN ${isSentinel}           THEN '${CellDeleteReason.BELOW_LOD}'
        WHEN ${classCode} IS NULL    THEN '${CellDeleteReason.UNKNOWN_CLASS}'
        ELSE NULL
      END AS ${prop}_cell_reason`);

      c1.push(`FALSE AS ${prop}_unit_converted`);
      c1.push(`FALSE AS ${prop}_value_rounded`);
      c1.push(`(NOT ${isMissing} AND NOT (${isNumericRaw}) AND ${classCode} IS NOT NULL) AS ${prop}_label_resolved`);
      continue;
    }

    const formula = parseCleaningFormula(cfg.conversion_formula, cfg.conversion_type, prop);
    // The Procedure's ratio is the same for every row of the column, so it goes in as a parameter.
    const extractionRatio = cfg.extraction_ratio != null ? `${p(cfg.extraction_ratio)}::numeric` : 'NULL::numeric';
    // A reference with no value (no depth, a point's area, no usable ratio, and Reference values until
    // they are sampled) binds to NULL, so the cell is not convertible.
    const bindFor =
      (x: string): FormulaBinding =>
      input => {
        if (input.kind === 'x') return x;
        if (input.namespace === 'metadata' && input.name === 'depth') return layerThickness;
        if (input.namespace === 'metadata' && input.name === 'area') return polygonArea;
        if (input.namespace === 'procedure' && input.name === 'extraction_ratio') return extractionRatio;
        return 'NULL::numeric';
      };
    const converted = formula === 'unparsable' ? 'NULL::numeric' : formula ? formulaToSql(formula, bindFor(rawNum)) : rawNum;
    const isConverting = formula === 'unparsable' || (formula !== null && formulaType(formula) !== UnitConversionType.IDENTITY);

    const minVal = cfg.min_val ?? 0;
    let maxExpr: string | undefined;
    if (cfg.max_val != null) {
      maxExpr = p(cfg.max_val);
    } else if (isPercentUnit(cfg.standard_unit)) {
      maxExpr = p(100);
    } else if (isPercentUnit(cfg.original_unit)) {
      maxExpr = formula === 'unparsable' ? 'NULL::numeric' : formula ? formulaToSql(formula, bindFor('100.0::numeric')) : p(100);
    }

    const inRange = maxExpr ? `(${converted}) BETWEEN ${p(minVal)} AND ${maxExpr}` : `(${converted}) >= ${p(minVal)}`;

    // Rejection flags (evaluated in CASE order — earlier wins).
    // Non-numeric must be first so the numeric cast in later conditions is safe. Only the checks on
    // the text (null, non-numeric, the outside-LOD marker) look at the raw value; the rest look at the
    // converted value, in the standard unit the limits are given in — so a log value below 0 (Ksat in
    // log10(cm/day)) is kept when its conversion is positive.
    const isNull = `raw.${prop} IS NULL`;
    const isNonNum = `${rawText} !~ ${NUMERIC_RE}`;
    const isSentinel = `${rawNum} = ${OUTSIDE_LOD_VALUE}`;
    const isNotConvertible = `(${converted}) IS NULL`;
    const isNeg = `(${converted}) < 0`;
    const isZero = `(${converted}) = 0`;
    const isOob = `NOT (${inRange})`;

    c1.push(`
      CASE
        WHEN ${isNull}           THEN NULL
        WHEN ${isNonNum}         THEN NULL
        WHEN ${isSentinel}       THEN NULL
        WHEN ${isNotConvertible} THEN NULL
        WHEN ${isNeg}            THEN NULL
        WHEN ${isZero}           THEN NULL
        WHEN ${isOob}            THEN NULL
        ELSE ROUND((${converted}), 3)
      END AS ${prop}_cleaned`);

    c1.push(`
      CASE
        WHEN ${isNull}           THEN NULL
        WHEN ${isNonNum}         THEN '${CellDeleteReason.NON_NUMERIC}'
        WHEN ${isSentinel}       THEN '${CellDeleteReason.BELOW_LOD}'
        WHEN ${isNotConvertible} THEN '${CellDeleteReason.NOT_CONVERTIBLE}'
        WHEN ${isNeg}            THEN '${CellDeleteReason.NEGATIVE_VALUE}'
        WHEN ${isZero}           THEN '${CellDeleteReason.ZERO_VALUE}'
        WHEN ${isOob}            THEN '${CellDeleteReason.OOB}'
        ELSE NULL
      END AS ${prop}_cell_reason`);

    // Modification flags — only set when the value actually survives all checks. A CASE rather than
    // an AND chain, so the numeric cast only runs once the text is known to be numeric.
    const isValid = `CASE
        WHEN ${isNull} OR ${isNonNum} OR ${isSentinel} THEN FALSE
        ELSE COALESCE(NOT (${isNotConvertible} OR ${isNeg} OR ${isZero} OR ${isOob}), FALSE)
      END`;
    c1.push(isConverting ? `(${isValid}) AS ${prop}_unit_converted` : `FALSE AS ${prop}_unit_converted`);

    c1.push(`((${isValid}) AND (${converted}) != ROUND((${converted}), 3)) AS ${prop}_value_rounded`);
    c1.push(`FALSE AS ${prop}_label_resolved`);
  }

  // Full-row duplicate detection on raw (pre-cleaning) values so that an exact
  // copy of a row is tagged duplicate_row regardless of how its cells clean.
  const fullRowPartition = [
    'ST_AsBinary(raw.geometry)',
    minDepthRaw,
    maxDepthRaw,
    sdCol ? `raw.${sdCol}::text` : 'NULL::text',
    hzCol ? `raw.${hzCol}::text` : 'NULL::text',
    licCol ? `raw.${licCol}::text` : 'NULL::text',
    ...props.map(([prop]) => `raw.${prop}`),
  ].join(', ');
  c1.push(`ROW_NUMBER() OVER (PARTITION BY ${fullRowPartition} ORDER BY raw.record_id) AS _full_row_rn`);

  const cte1 = `cell_cleaned AS MATERIALIZED (
  SELECT
    ${c1.join(',\n    ')}
  FROM ${table} raw
)`;

  // Dominant data type over raw rows (ADR 0012): the tally deliberately includes
  // rows deleted for other reasons (duplicates, invalid coords, user drops);
  // ties go to point. Empty when the file has no point/polygonal rows at all.
  const cteDominant = `dominant_data_type AS MATERIALIZED (
  SELECT _data_type AS data_type
  FROM cell_cleaned
  WHERE _data_type IS NOT NULL
  GROUP BY _data_type
  ORDER BY COUNT(*) DESC, (_data_type = '${GISDataType.POINT}') DESC
  LIMIT 1
)`;

  const c2Cols = [
    'cc.record_id',
    'cc.geom',
    'cc._data_type',
    'cc.sampling_date',
    'cc.horizon',
    'cc.license',
    'cc.min_depth',
    'cc.max_depth',
    'cc.depth_format_invalid',
    'cc._full_row_rn',
    ...props.map(([prop]) => `cc.${prop}_cleaned`),
  ];

  const deleteKeys = [...props.map(([prop]) => `'${prop}'`), `'min_depth'`, `'max_depth'`];
  const deleteVals = [
    ...props.map(([prop]) => `cc.${prop}_cell_reason`),
    `CASE WHEN cc.min_depth_was_negative THEN '${CellDeleteReason.NEGATIVE_VALUE}'::text ELSE NULL END`,
    `CASE WHEN cc.max_depth_was_negative THEN '${CellDeleteReason.NEGATIVE_VALUE}'::text ELSE NULL END`,
  ];
  const cellDeleteReasons = `(
    SELECT NULLIF(jsonb_object_agg(k, v), '{}'::jsonb)
    FROM unnest(
      ARRAY[${deleteKeys.join(', ')}]::text[],
      ARRAY[${deleteVals.join(', ')}]::text[]
    ) AS t(k, v)
    WHERE v IS NOT NULL
  ) AS cell_delete_reasons`;

  const modifyKeys = [...props.map(([prop]) => `'${prop}'`), `'min_depth'`, `'max_depth'`];
  const modifyVals = [
    ...props.map(
      ([prop]) =>
        `NULLIF(to_jsonb(ARRAY_REMOVE(ARRAY[
        CASE WHEN cc.${prop}_unit_converted THEN '${CellModifyReason.UNIT_CONVERTED}'::text ELSE NULL END,
        CASE WHEN cc.${prop}_value_rounded  THEN '${CellModifyReason.VALUE_ROUNDED}'::text  ELSE NULL END,
        CASE WHEN cc.${prop}_label_resolved THEN '${CellModifyReason.LABEL_RESOLVED}'::text ELSE NULL END
      ], NULL)), '[]'::jsonb)`,
    ),
    `CASE WHEN cc.min_depth_rounded THEN '["${CellModifyReason.DEPTH_ROUNDED}"]'::jsonb ELSE NULL END`,
    `CASE WHEN cc.max_depth_rounded THEN '["${CellModifyReason.DEPTH_ROUNDED}"]'::jsonb ELSE NULL END`,
  ];
  const cellModifyReasons = `(
    SELECT NULLIF(jsonb_object_agg(k, v), '{}'::jsonb)
    FROM unnest(
      ARRAY[${modifyKeys.join(', ')}]::text[],
      ARRAY[${modifyVals.join(', ')}]::jsonb[]
    ) AS t(k, v)
    WHERE v IS NOT NULL
  ) AS cell_modify_reasons`;

  const cte2 = `cell_deduped AS MATERIALIZED (
  SELECT
    ${[...c2Cols, cellDeleteReasons, cellModifyReasons].join(',\n    ')}
  FROM cell_cleaned cc
)`;

  // Row-level checks; minimum-data-requirement uses the post-dedup cleaned values.
  const finalCleaned = props.length ? props.map(([p]) => `cd.${p}_cleaned`).join(', ') : 'NULL';

  const dropClause = config.drop_records?.length
    ? `WHEN cd.record_id IN (${config.drop_records.join(', ')}) THEN '${RowDeleteReason.USER_DELETION}'`
    : '';

  // mixed_data_type must stay first: losing-type rows always report under it and
  // never linger in the preview, even when they are also user-dropped (ADR 0012).
  const cte3 = `cleaning_result AS MATERIALIZED (
  SELECT
    cd.*,
    CASE
      WHEN cd.geom IS NOT NULL
       AND (cd._data_type IS NULL OR cd._data_type != (SELECT data_type FROM dominant_data_type))
        THEN '${RowDeleteReason.MIXED_DATA_TYPE}'
      ${dropClause}
      WHEN cd.geom IS NULL
        THEN '${RowDeleteReason.MINIMUM_DATA_REQUIREMENT}'
      WHEN ST_GeometryType(cd.geom)='ST_Point' AND (ST_X(cd.geom) NOT BETWEEN -180 AND 180
        OR ST_Y(cd.geom) NOT BETWEEN -90 AND 90) OR ST_GeometryType(cd.geom) IN ('ST_Polygon', 'ST_MultiPolygon') AND NOT ST_IsValid(cd.geom)
        THEN '${RowDeleteReason.INVALID_COORDINATES}'
      WHEN cd.depth_format_invalid
        THEN '${RowDeleteReason.INVALID_DEPTH_INTERVAL}'
      WHEN cd.min_depth IS NOT NULL
       AND cd.max_depth IS NOT NULL
       AND cd.min_depth >= cd.max_depth
        THEN '${RowDeleteReason.INVALID_DEPTH_INTERVAL}'
      WHEN cd._full_row_rn > 1
        THEN '${RowDeleteReason.DUPLICATE_ROW}'
      WHEN COALESCE(${finalCleaned}) IS NULL
        THEN '${RowDeleteReason.MINIMUM_DATA_REQUIREMENT}'
      ELSE NULL
    END AS final_row_delete_reason
  FROM cell_deduped cd
)`;

  const cte = [cte1, cteDominant, cte2, cte3].join(',\n');

  return {
    cte: `WITH\n${cte}`,
    values,
    propertyCols: props.map(([prop]) => prop),
  };
}
