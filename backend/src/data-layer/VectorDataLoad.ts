import { EntityManager } from 'typeorm';
import { DATA_PREVIEW_SIZE } from '../constants/constants';
import { DataCleaningConfig } from '../interfaces/DataMapping';
import { SoilRecord } from '../interfaces/Record';
import FeatureEntity from '../entities/Feature';
import LicenseEntity from '../entities/License';
import LayerEntity from '../entities/Layer';
import DatasetLayerEntity from '../entities/DatasetLayer';
import ObservationEntity from '../entities/Observation';
import { sanitizeField } from '../utils/utils';
import { LayerFields } from '../types/DataMapping';
import { createCursor, decodeCursor, encodeCursor } from '../utils/cursor';
import { buildCleaningCte } from './CleaningCte';
import {
  CleaningReport,
  RowDeleteReason,
  CellDeleteReason,
  CellModifyReason,
  LongFormatStats,
  ReferenceSourceCount,
} from '../interfaces/CleaningReport';
import { hasClasses, isStorableClassValue } from '../utils/soilPropertyClasses';

export default class VectorDataLoad {
  getDataPreview = async (
    entityManager: EntityManager,
    dataMappingConfig: DataCleaningConfig,
    fileId: string,
    limit: number = DATA_PREVIEW_SIZE,
    includeUserDropped: boolean = true,
    cursor?: string,
    sort?: string,
  ): Promise<SoilRecord[]> => {
    const { cte, values, propertyCols } = buildCleaningCte(dataMappingConfig, fileId);
    const extraValues: unknown[] = [];
    const p = (val: unknown) => {
      extraValues.push(val);
      return `$${values.length + extraValues.length}`;
    };

    const selectCols = [
      'record_id',
      'ST_AsGeoJSON(geom)::json AS geometry',
      'sampling_date',
      'horizon',
      'min_depth',
      'max_depth',
      'license',
      ...propertyCols.map(prop => `${prop}_cleaned AS ${prop}`),
    ];

    let sortKey: string | undefined;
    let sortExpr: string | undefined;
    let isDesc = false;
    let orderClause = 'ORDER BY record_id ASC';

    if (sort) {
      isDesc = sort.startsWith('-');
      sortKey = isDesc ? sort.substring(1) : sort;
      const dir = isDesc ? 'DESC' : 'ASC';
      sortExpr = buildSortExpr(sortKey, dataMappingConfig);
      orderClause = `ORDER BY ${sortExpr} ${dir} NULLS ${isDesc ? 'FIRST' : 'LAST'}, record_id ${dir}`;
    }

    let cursorClause = '';
    if (cursor) {
      const decoded = decodeCursor(cursor);
      if (sortExpr && decoded.column) {
        if (decoded.value !== null && decoded.value !== undefined) {
          const operator = isDesc ? '<' : '>';
          cursorClause = `AND (${sortExpr}, record_id) ${operator} (${p(decoded.value)}, ${p(decoded.id)})`;
        } else if (isDesc) {
          // DESC NULLS FIRST: remaining nulls (id < cursor) plus all non-null rows that follow
          cursorClause = `AND ((${sortExpr} IS NULL AND record_id < ${p(decoded.id)}) OR ${sortExpr} IS NOT NULL)`;
        } else {
          // ASC NULLS LAST: only remaining null rows with higher id
          cursorClause = `AND ${sortExpr} IS NULL AND record_id > ${p(decoded.id)}`;
        }
      } else {
        cursorClause = `AND record_id > ${p(decoded.id)}`;
      }
    }

    // User-dropped records are retained and marked as delete=true in the UI for the data preview, should be excluded from the response for the bulk-load
    const statusFilter = includeUserDropped
      ? `(final_row_delete_reason IS NULL OR final_row_delete_reason = '${RowDeleteReason.USER_DELETION}')`
      : `final_row_delete_reason IS NULL`;
    const sql = `
      ${cte}
      SELECT ${selectCols.join(', ')}, CASE WHEN final_row_delete_reason = '${RowDeleteReason.USER_DELETION}' THEN TRUE ELSE FALSE END AS user_dropped
      FROM cleaning_result
      WHERE ${statusFilter}
      ${cursorClause}
      ${orderClause}
      LIMIT ${parseInt(String(limit), 10)}
    `;
    const results = await entityManager.query(sql, [...values, ...extraValues]);
    return results.map((r: any) => {
      const cursorValue = sortKey ? r[sortKey] : undefined;
      const encodedCursor = encodeCursor(createCursor(String(r.record_id), sort, cursorValue));
      return { ...r, cursor: encodedCursor };
    });
  };

  getDataPreviewStats = async (
    entityManager: EntityManager,
    dataMappingConfig: DataCleaningConfig,
    fileId: string,
  ): Promise<CleaningReport> => {
    const { cte, values, hasReferenceSources } = buildCleaningCte(dataMappingConfig, fileId);
    const schema = process.env.POSTGRES_SCHEMA;
    // Unit conversions are counted per column, so each can carry where its Reference values came from
    const query = `${cte},
      row_stats AS (
        SELECT final_row_delete_reason AS reason, COUNT(*)::int AS count
        FROM cleaning_result WHERE final_row_delete_reason IS NOT NULL
        GROUP BY final_row_delete_reason
      ),
      cell_delete_stats AS (
        SELECT val AS reason, key AS property, COUNT(*)::int AS count
        FROM cleaning_result,
            jsonb_each_text(cell_delete_reasons) AS t(key, val)
        WHERE cell_delete_reasons IS NOT NULL AND final_row_delete_reason IS NULL
        GROUP BY val, key
      ),
      cell_modify_stats AS (
        SELECT reason, property, COUNT(*)::int AS count
        FROM (
          SELECT r.reason, CASE WHEN r.reason = '${CellModifyReason.UNIT_CONVERTED}' THEN t.prop END AS property
          FROM cleaning_result,
              jsonb_each(cell_modify_reasons) AS t(prop, arr),
              jsonb_array_elements_text(t.arr) AS r(reason)
          WHERE cell_modify_reasons IS NOT NULL AND final_row_delete_reason IS NULL
        ) sub
        GROUP BY reason, property
      )${
        hasReferenceSources
          ? `,
      reference_stats AS (
        SELECT t.prop AS column_name, s.code AS property, s.source, COUNT(*)::int AS count
        FROM cleaning_result,
            jsonb_each(reference_sources) AS t(prop, refs),
            jsonb_each_text(t.refs) AS s(code, source)
        WHERE reference_sources IS NOT NULL AND final_row_delete_reason IS NULL
        GROUP BY t.prop, s.code, s.source
      )`
          : ''
      }
    SELECT
      (SELECT COUNT(*)::int FROM cleaning_result WHERE final_row_delete_reason IS NOT NULL) AS rows_deleted,
      (SELECT COALESCE(SUM(count),0)::int FROM cell_delete_stats)  AS cells_deleted,
      (SELECT COALESCE(SUM(count),0)::int FROM cell_modify_stats)  AS values_modified,
      (SELECT data_type FROM dominant_data_type)                   AS gis_datatype,
      (SELECT json_agg(row_stats)         FROM row_stats)           AS row_deletions,
      (SELECT json_agg(cell_delete_stats) FROM cell_delete_stats)   AS cell_deletions,
      (SELECT json_agg(cell_modify_stats) FROM cell_modify_stats)   AS modifications${
        hasReferenceSources
          ? `,
      (SELECT json_agg(json_build_object(
          'column_name', rs.column_name, 'property', rs.property, 'source', rs.source, 'count', rs.count,
          'dataset', d.slug, 'dataset_name', d.name
        ) ORDER BY rs.column_name, rs.property, rs.count DESC)
       FROM reference_stats rs
       -- Compared as text: 'file' is no uuid, and the join may test it before the source check
       LEFT JOIN ${schema}.raster_layers rl ON rs.source <> 'file' AND rl.id::text = rs.source
       LEFT JOIN ${schema}.datasets d ON d.id = rl.dataset_id)  AS reference_sources`
          : ''
      }`;
    // Workaround using raw query to be able to use dynamic table name without entity
    const [row] = await entityManager.query(query, values);
    // What the pivot of a long File left out before the cleaning saw it (docs/adr/0081)
    const [file]: { long_format: LongFormatStats | null }[] = await entityManager.query(
      `SELECT metadata -> 'long_format_stats' AS long_format FROM files WHERE id = $1`,
      [fileId],
    );

    const referencesByColumn = new Map<string, ReferenceSourceCount[]>();
    for (const r of (row.reference_sources ?? []) as any[]) {
      const counts = referencesByColumn.get(r.column_name) ?? [];
      counts.push({
        property: r.property,
        source:
          r.source === 'file' ? 'file' : { raster_layer_id: r.source, dataset: r.dataset ?? null, dataset_name: r.dataset_name ?? null },
        count: r.count,
      });
      referencesByColumn.set(r.column_name, counts);
    }

    return {
      summary: {
        rows_deleted: row.rows_deleted,
        cells_deleted: row.cells_deleted,
        values_modified: row.values_modified,
      },
      gis_datatype: row.gis_datatype ?? null,
      row_deletions: (row.row_deletions ?? []).map((r: any) => ({ reason: r.reason as RowDeleteReason, count: r.count })),
      cell_deletions: (row.cell_deletions ?? []).map((r: any) => ({
        reason: r.reason as CellDeleteReason,
        property: r.property,
        count: r.count,
      })),
      modifications: (row.modifications ?? []).map((r: any) => {
        const references = r.property ? referencesByColumn.get(r.property) : undefined;
        return {
          reason: r.reason as CellModifyReason,
          count: r.count,
          ...(r.property && { property: r.property }),
          ...(references && { references }),
        };
      }),
      ...(file?.long_format && { long_format: file.long_format }),
    };
  };

  getDataCount = async (
    entityManager: EntityManager,
    dataMappingConfig: DataCleaningConfig,
    fileId: string,
    includeUserDropped: boolean = true,
  ): Promise<number> => {
    const { cte, values } = buildCleaningCte(dataMappingConfig, fileId);
    // Must stay in step with getDataPreview's statusFilter: the bulk loader derives its
    // progress denominator from this count and pages with includeUserDropped = false.
    const statusFilter = includeUserDropped
      ? `(final_row_delete_reason IS NULL OR final_row_delete_reason = '${RowDeleteReason.USER_DELETION}')`
      : `final_row_delete_reason IS NULL`;
    const query = `${cte} SELECT COUNT(*) AS count
      FROM cleaning_result
      WHERE ${statusFilter}`;
    const result = await entityManager.query(query, values);
    return parseInt(result[0].count, 10);
  };

  rawRecordToDataModel = async (
    entityManager: EntityManager,
    dataMappingConfig: DataCleaningConfig,
    record: SoilRecord,
    datasetId: string,
  ): Promise<any> => {
    const sanitizedRecord = Object.fromEntries(
      Object.entries(record).map(([key, value]) => {
        return [sanitizeField(key), value];
      }),
    ) as SoilRecord;
    // Upsert feature by geom
    const feature = await entityManager
      .createQueryBuilder()
      .insert()
      .into(FeatureEntity)
      .values({
        geom: () => `ST_GeomFromGeoJSON(:geom)`,
      })
      .setParameter('geom', sanitizedRecord.geometry)
      .orUpdate(['geom'], ['geom_hash'])
      .returning('id')
      .execute();
    const featureId = feature.raw[0]?.id;

    // Upsert license
    const license = sanitizedRecord.license;
    let licenseId: string | null = null;
    if (license) {
      licenseId =
        (
          await entityManager.findOne(LicenseEntity, {
            where: [{ name: license }, { full_name: license }],
          })
        )?.id || null;
      if (!licenseId) {
        const newLicense = entityManager.create(LicenseEntity, { name: license });
        licenseId = (await entityManager.save(newLicense)).id;
      }
    }
    sanitizedRecord.license = licenseId;

    // Dynamic layer select/insert
    const metadataVals: Record<string, any> = {};
    const metadataCols: string[] = [];
    for (const mappedData of Object.values(LayerFields)) {
      if (sanitizedRecord[mappedData] !== null) {
        metadataVals[mappedData] = sanitizedRecord[mappedData];
      }
      metadataCols.push(mappedData);
    }

    const layer = await entityManager
      .createQueryBuilder()
      .insert()
      .into(LayerEntity)
      .values(metadataVals)
      .orUpdate(metadataCols, metadataCols)
      .returning('id')
      .execute();
    const layerId = layer.raw[0]?.id;

    // create rows with internal mapping key
    const datasetLayerRows: Record<string, any>[] = [];
    const observationRows: Record<string, any>[] = [];

    for (const [col, data] of Object.entries(dataMappingConfig.property_cols)) {
      const value = sanitizedRecord[col];
      // Throwing fails the whole request, whose transaction then rolls back every record in it.
      if (hasClasses(data.classes) ? !isStorableClassValue(data.classes, value, col) : !value) continue;

      const soilPropertyId: string = data.property_id!;

      datasetLayerRows.push({
        dataset_id: datasetId,
        layer_id: layerId!,
        feature_id: featureId!,
        soil_property_id: soilPropertyId,
        _key: `${datasetId}_${layerId}_${featureId}_${soilPropertyId}`,
      });

      const procedureId: string | null = data.procedure_id ?? null;

      observationRows.push({
        soil_property_key: `${datasetId}_${layerId}_${featureId}_${soilPropertyId}`,
        procedure_id: procedureId,
        value: value,
      });
    }
    const dedupedDatasetLayerRows = Array.from(new Map(datasetLayerRows.map(r => [r['_key'], r])).values());
    // upsert datasetLayers
    const insertedDatasetLayers = await entityManager
      .createQueryBuilder()
      .insert()
      .into(DatasetLayerEntity)
      .values(dedupedDatasetLayerRows)
      .orUpdate(['dataset_id', 'layer_id', 'feature_id', 'soil_property_id'], ['dataset_id', 'layer_id', 'feature_id', 'soil_property_id'])
      .returning(['id', 'dataset_id', 'layer_id', 'feature_id', 'soil_property_id'])
      .execute();

    const datasetLayerIdMap = new Map<string, string>();
    if (insertedDatasetLayers.raw) {
      for (const row of insertedDatasetLayers.raw) {
        const key = `${row.dataset_id}_${row.layer_id}_${row.feature_id}_${row.soil_property_id}`;
        datasetLayerIdMap.set(key, row.id);
      }
    }
    // prep observations with dataset_layer_id
    const finalObservationRows = observationRows.map(r => {
      const datasetLayerId = datasetLayerIdMap.get(r['soil_property_key']);
      if (!datasetLayerId) {
        throw new Error(`datasetLayerId missing for observation key: ${r['soil_property_key']}`);
      }
      return {
        dataset_layer_id: datasetLayerId,
        procedure_id: r['procedure_id'],
        value: r['value'],
      };
    });
    // Two columns of one property and procedure that hold the same value make one Observation.
    // Sent twice, the upsert below fails: one statement cannot touch a row a second time.
    const dedupedObservationRows = Array.from(
      new Map(finalObservationRows.map(r => [`${r.dataset_layer_id}_${r.procedure_id}_${numericKey(r.value)}`, r])).values(),
    );
    // upsert observations
    if (dedupedObservationRows.length > 0) {
      await entityManager
        .createQueryBuilder()
        .insert()
        .into(ObservationEntity)
        .values(dedupedObservationRows)
        .orUpdate(['dataset_layer_id', 'procedure_id', 'value'], ['dataset_layer_id', 'procedure_id', 'value'])
        .execute();
    }
  };
}

/** A value as the numeric column compares it: '6.80', '06.8' and 6.8 are one value. */
export const numericKey = (value: unknown): string => {
  const text = String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return String(Number(text));
  const key = text
    .replace(/^(-?)0+(?=\d)/, '$1')
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
  return key === '-0' ? '0' : key;
};

const buildSortExpr = (sortKey: string, dataMappingConfig: DataCleaningConfig): string => {
  const propConfig = dataMappingConfig.property_cols[sortKey];
  if (propConfig) return `${sortKey}_cleaned`;
  return sortKey;
};
