import { randomUUID } from 'crypto';
import { describe, it, expect, beforeEach } from '@jest/globals';
import { getEntityManager } from '../../src/utils/data-source';
import { getRawTableName } from '../../src/utils/utils';
import { DATA_PREVIEW_SIZE, OUTSIDE_LOD_VALUE } from '../../src/constants/constants';
import {
  addRasterData,
  addSyntheticIngestionData,
  addSyntheticIngestionDataManyCols,
  syntheticIngestionDataOptions,
} from '../../src/utils/mock';
import { createReferenceTable, insertReferenceValues } from '../../src/data-layer/ReferenceTable';
import { PropertyCleaningConfig } from '../../src/interfaces/PropertyMapping';
import VectorDataLoad, { numericKey } from '../../src/data-layer/VectorDataLoad';
import { buildCleaningCte } from '../../src/data-layer/CleaningCte';
import DataMappingService from '../../src/services/DataMappingService';
import { RequestData } from '../../src/interfaces/RequestData';
import FeatureEntity from '../../src/entities/Feature';
import LayerEntity from '../../src/entities/Layer';
import DatasetLayerEntity from '../../src/entities/DatasetLayer';
import ObservationEntity from '../../src/entities/Observation';
import { SoilRecord } from '../../src/interfaces/Record';
import { DataCleaningConfig } from '../../src/interfaces/DataMapping';
import { CellModifyReason, CleaningReport, RowDeleteReason, CellDeleteReason } from '../../src/interfaces/CleaningReport';
import { UnitConversionType } from '../../src/types/data';

describe('VectorDataLoad class', () => {
  it('Data preview and stats should be generated based on parsed data mapping', async () => {
    const { file, dataMapping } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    const vdl = new VectorDataLoad();
    const entityManager = await getEntityManager();
    const mockToken = {
      sub: 'mock-sub',
      scope: 'mock-scope',
      raw: 'raw-auth-token',
      email: 'mock-email',
      isDataAdmin: true,
      isSuperAdmin: false,
      isInternalRequest: false,
    };
    const requestData: RequestData = {
      entityManager,
      token: mockToken,
      entitlements: {},
    };
    const service = new DataMappingService();
    const dataMappingConfig = await service.parseDataMapping(requestData, dataMapping.id);
    const results = await vdl.getDataPreview(entityManager, dataMappingConfig, file.id);
    // Results: after removal of min_val, max_val, minimum data requirement (Including sentinel): 6 (with user-deleted records)
    expect(results.length).toBe(6);
    expect(results.filter(r => r.user_dropped === true).length).toBe(dataMappingConfig.drop_records?.length);
    const resultBdfi33 = results.map(r => parseFloat(r.bdfi33 as string)).filter(n => !isNaN(n));
    const maxBdfi33 = resultBdfi33.length ? Math.max(...resultBdfi33) : null;
    expect(maxBdfi33).toBeLessThanOrEqual(syntheticIngestionDataOptions.columnMapping.bdfi33.max_val);
    const resultBdfiod = results.map(r => parseFloat(r.bdfiod as string)).filter(n => !isNaN(n));
    const minBdfiod = resultBdfiod.length ? Math.min(...resultBdfiod) : null;
    expect(minBdfiod).toBeGreaterThanOrEqual(syntheticIngestionDataOptions.columnMapping.bdfiod.min_val);
    const resultRecordIds = results.map(r => parseFloat(r.record_id as unknown as string));
    const maxRecordId = Math.max(...resultRecordIds);
    expect(maxRecordId).toBe(10137);
    // bdfi33 in raw data insert has 6 non-null values, 3 of them are 0 or negative (should be NULL), 1 is out of bounds (original unit %, value>100), and 2 of them are below LOD (should be NULL and reported as below_lod)
    expect(resultBdfi33.length).toBe(2);
    expect(resultBdfi33.filter(n => n === OUTSIDE_LOD_VALUE).length).toBe(0);
    // Stats values should be coherent with cleaned up data:
    const stats = await vdl.getDataPreviewStats(entityManager, dataMappingConfig, file.id);
    expect(stats.summary.rows_deleted - dataMappingConfig.drop_records!.length).toBe(DATA_PREVIEW_SIZE - results.length);
    expect(
      stats.row_deletions
        .filter(rd => rd.reason === RowDeleteReason.USER_DELETION)
        .map(f => f.count)
        .pop(),
    ).toBe(dataMappingConfig.drop_records?.length);
    // Values with >3 decimals: 2
    expect(
      stats.modifications
        .filter(rd => rd.reason === CellModifyReason.VALUE_ROUNDED)
        .map(f => f.count)
        .pop(),
    ).toBe(2);
  });
  it('sorted cursor pagination should visit every record exactly once', async () => {
    const { file, dataMapping } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    const vdl = new VectorDataLoad();
    const entityManager = await getEntityManager();
    const mockToken = {
      sub: 'mock-sub',
      scope: 'mock-scope',
      raw: 'raw-auth-token',
      email: 'mock-email',
      isDataAdmin: true,
      isSuperAdmin: false,
      isInternalRequest: false,
    };
    const requestData: RequestData = { entityManager, token: mockToken, entitlements: {} };
    const service = new DataMappingService();
    const dataMappingConfig = await service.parseDataMapping(requestData, dataMapping.id);

    const allIds: number[] = [];
    let cursor: string | undefined;
    let iterations = 0;

    do {
      const page = await vdl.getDataPreview(entityManager, dataMappingConfig, file.id, 3, true, cursor, 'min_depth');
      if (!page.length) break;
      allIds.push(...page.map(r => Number(r.record_id)));
      cursor = page[page.length - 1].cursor as string;
      iterations++;
    } while (iterations < 20);

    // Results: after removal of min_val, max_val, minimum data requirement (Including sentinel and user-dropped values): 6
    expect(allIds).toHaveLength(6);
    expect(new Set(allIds).size).toBe(6);
  });
  describe('Data preview should clean the values as required', () => {
    let fileId: string | null = null;
    let dataMappingConfig: DataCleaningConfig | null = null;

    beforeEach(async () => {
      const { file, dataMapping } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
      const entityManager = await getEntityManager();
      const mockToken = {
        sub: 'mock-sub',
        scope: 'mock-scope',
        raw: 'raw-auth-token',
        email: 'mock-email',
        isDataAdmin: true,
        isSuperAdmin: false,
        isInternalRequest: false,
      };
      const requestData: RequestData = {
        entityManager,
        token: mockToken,
        entitlements: {},
      };
      const service = new DataMappingService();
      dataMappingConfig = await service.parseDataMapping(requestData, dataMapping.id);
      fileId = file.id;
    });

    it('should parse "depth" field to min and max depth and round to int', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      const dataMappingDepthRange: DataCleaningConfig = {
        ...dataMappingConfig!,
        metadata_cols: {
          sampling_date: 'date',
          license: 'licence',
          horizon: 'layer_name',
          depth: 'depthrange',
        },
      };
      const results = await vdl.getDataPreview(entityManager, dataMappingDepthRange, fileId!);
      expect(results[0].min_depth).toBe(101);
      expect(results[0].max_depth).toBe(200);
      // Stats values should be coherent with cleaned up data:
      const stats = await vdl.getDataPreviewStats(entityManager, dataMappingDepthRange, fileId!);
      expect(
        stats.modifications
          .filter(m => m.reason === CellModifyReason.DEPTH_ROUNDED)
          .map(f => f.count)
          .pop(),
      ).toBe(results.length - dataMappingDepthRange.drop_records!.length);
    });

    it('should remove rows with invalid ranges in "depth" field', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      const dataMappingDepthRange: DataCleaningConfig = {
        ...dataMappingConfig!,
        metadata_cols: {
          sampling_date: 'date',
          license: 'licence',
          horizon: 'layer_name',
          depth: 'depthrange2',
        },
      };
      // depth2 column has 4 values with 2 hyphens and 4 values with integer
      const stats = await vdl.getDataPreviewStats(entityManager, dataMappingDepthRange, fileId!);
      expect(
        stats.row_deletions
          .filter(rd => rd.reason === RowDeleteReason.INVALID_DEPTH_INTERVAL)
          .map(f => f.count)
          .pop(),
      ).toBe(8);
    });
    it('should set negative min/max depth values to NULL', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      const dataMappingNegativeDepths: DataCleaningConfig = {
        ...dataMappingConfig!,
        metadata_cols: {
          sampling_date: 'date',
          license: 'licence',
          horizon: 'layer_name',
          min_depth: 'min_depth2',
          max_depth: 'max_depth2',
        },
      };
      const results = await vdl.getDataPreview(entityManager, dataMappingNegativeDepths, fileId!);
      expect(results.map(r => r.min_depth).filter(n => n !== null).length).toBe(0);
      expect(results.map(r => r.max_depth).filter(n => n !== null).length).toBe(0);
      // Stats values should be coherent with cleaned up data:
      const stats = await vdl.getDataPreviewStats(entityManager, dataMappingNegativeDepths, fileId!);
      expect(
        stats.cell_deletions
          .filter(m => m.reason === CellDeleteReason.NEGATIVE_VALUE && m.property === 'max_depth')
          .map(f => f.count)
          .pop(),
      ).toBe(results.length - dataMappingNegativeDepths.drop_records!.length);
      expect(
        stats.cell_deletions
          .filter(m => m.reason === CellDeleteReason.NEGATIVE_VALUE && m.property === 'min_depth')
          .map(f => f.count)
          .pop(),
      ).toBe(results.length - dataMappingNegativeDepths.drop_records!.length);
    });
    it('should set depths deeper than smallint can store to NULL, as out_of_bounds cell deletions', async () => {
      const entityManager = await getEntityManager();
      const table = `${process.env.POSTGRES_SCHEMA}.${getRawTableName(fileId!)}`;
      // raw min, raw max, cleaned min, cleaned max, min deletion, max deletion, min rounded
      const depthCases: [string, string, number | null, number | null, string | null, string | null, boolean][] = [
        ['40000', '40010', null, null, CellDeleteReason.OOB, CellDeleteReason.OOB, false],
        // 32767.6 would round past smallint, so it is too deep, not rounded
        ['10', '32767.6', 10, null, null, CellDeleteReason.OOB, false],
        ['10.4', '32767', 10, 32767, null, null, true],
      ];
      const recordIds: number[] = (
        await entityManager.query(`SELECT record_id FROM ${table} ORDER BY record_id LIMIT $1`, [depthCases.length])
      ).map((r: { record_id: string }) => Number(r.record_id));
      await entityManager.query(`ALTER TABLE ${table} ADD COLUMN deep_min text, ADD COLUMN deep_max text`);
      for (const [i, [rawMin, rawMax]] of depthCases.entries()) {
        await entityManager.query(`UPDATE ${table} SET deep_min = $1, deep_max = $2 WHERE record_id = $3`, [rawMin, rawMax, recordIds[i]]);
      }
      const config: DataCleaningConfig = {
        ...dataMappingConfig!,
        metadata_cols: { sampling_date: 'date', license: 'licence', horizon: 'layer_name', min_depth: 'deep_min', max_depth: 'deep_max' },
      };

      const { cte, values } = buildCleaningCte(config, fileId!);
      const rows: Array<{
        record_id: string;
        min_depth: number | null;
        max_depth: number | null;
        cell_delete_reasons: any;
        cell_modify_reasons: any;
      }> = await entityManager.query(
        `${cte} SELECT record_id, min_depth, max_depth, cell_delete_reasons, cell_modify_reasons FROM cleaning_result WHERE record_id = ANY($${values.length + 1})`,
        [...values, recordIds],
      );
      const byId = new Map(rows.map(r => [Number(r.record_id), r]));

      for (const [i, [rawMin, rawMax, minDepth, maxDepth, minDeletion, maxDeletion, minRounded]] of depthCases.entries()) {
        const row = byId.get(recordIds[i]!)!;
        expect({ rawMin, rawMax, min: row.min_depth, max: row.max_depth }).toEqual({ rawMin, rawMax, min: minDepth, max: maxDepth });
        expect({ rawMin, rawMax, deletions: row.cell_delete_reasons ?? {} }).toEqual({
          rawMin,
          rawMax,
          deletions: expect.objectContaining({
            ...(minDeletion ? { min_depth: minDeletion } : {}),
            ...(maxDeletion ? { max_depth: maxDeletion } : {}),
          }),
        });
        if (!minDeletion) expect(row.cell_delete_reasons?.min_depth).toBeUndefined();
        if (!maxDeletion) expect(row.cell_delete_reasons?.max_depth).toBeUndefined();
        expect({ rawMin, rawMax, minRounded: row.cell_modify_reasons?.min_depth ?? null }).toEqual({
          rawMin,
          rawMax,
          minRounded: minRounded ? [CellModifyReason.DEPTH_ROUNDED] : null,
        });
        // A too-deep depth is deleted, never also counted as rounded
        expect(row.cell_modify_reasons?.max_depth).toBeUndefined();
      }
    });
    it('should count converted values only when conversion formula is not "x"', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      const dataMappingStdUnit: DataCleaningConfig = {
        ...dataMappingConfig!,
        metadata_cols: {
          sampling_date: 'date',
          license: 'licence',
          horizon: 'layer_name',
          min_depth: 'min_depth2',
          max_depth: 'max_depth2',
        },
        property_cols: {
          ...dataMappingConfig!.property_cols,
          bdfiod: {
            ...dataMappingConfig!.property_cols.bdfiod,
            conversion_formula: 'x',
            original_unit: 'mmolc/dm3',
            standard_unit: 'mmolc/dm3',
          },
        },
      };
      const results = await vdl.getDataPreview(entityManager, dataMappingStdUnit, fileId!);
      const resultBdfi33 = results.map(r => parseFloat(r.bdfi33 as string)).filter(n => !isNaN(n) && n !== OUTSIDE_LOD_VALUE);
      expect(resultBdfi33.length).toBeGreaterThan(0);
      // Stats values should be coherent with cleaned up data:
      const stats = await vdl.getDataPreviewStats(entityManager, dataMappingStdUnit, fileId!);
      expect(
        stats.modifications
          .filter(m => m.reason === CellModifyReason.UNIT_CONVERTED)
          .map(f => f.count)
          .pop(),
      ).toBe(resultBdfi33.length);
    });
    it('should remove % soil property values above 100', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      const dataMappingPropertyPercent: DataCleaningConfig = {
        ...dataMappingConfig!,
        property_cols: {
          bdfi33: {
            property_id: dataMappingConfig!.property_cols.bdfi33.property_id,
            procedure_id: dataMappingConfig!.property_cols.bdfi33.procedure_id,
            conversion_id: dataMappingConfig!.property_cols.bdfi33.conversion_id,
            standard_unit: '%',
            conversion_formula: 'x*100',
          },
        },
      };
      const results = await vdl.getDataPreview(entityManager, dataMappingPropertyPercent, fileId!);
      const resultBdfi33 = results.map(r => parseFloat(r.bdfi33 as string)).filter(n => !isNaN(n) && n !== OUTSIDE_LOD_VALUE);
      // bdfi33 value in raw_data_insert.sql that are not 0, not negative, not BELOW_LOD and less than 1 (after converting, less than 100%) is 1
      expect(resultBdfi33.length).toBe(1);
    });
    it('should report non_numeric cell deletion for text column values mapped as properties', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      // depthrange contains '100.5-200 cm' for every row — a non-numeric string.
      // Including it as a property alongside bdfi33/bdfiod ensures rows still survive
      // minimum_data_requirement (other props have valid values), so the cell deletion
      // is visible in stats.
      const dataMappingWithTextProp: DataCleaningConfig = {
        ...dataMappingConfig!,
        property_cols: {
          ...dataMappingConfig!.property_cols,
          depthrange: { ...dataMappingConfig!.property_cols.bdfi33 },
        },
      };
      const stats = await vdl.getDataPreviewStats(entityManager, dataMappingWithTextProp, fileId!);
      const nonNumericDeletion = stats.cell_deletions.find(d => d.reason === CellDeleteReason.NON_NUMERIC && d.property === 'depthrange');
      expect(nonNumericDeletion).toBeDefined();
      expect(nonNumericDeletion!.count).toBeGreaterThan(0);
    });
    it('should null out values below LOD (-999) and report them as below_lod cell deletions', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      // bdfiod's default min_val (0.1, after the /10 conversion) would OOB-reject bdfiod for
      // rows 10085/10087 too, making the whole row fail minimum_data_requirement and hiding
      // the below_lod cell reason from the stats. Relax it so only bdfi33's sentinel is at play.
      const dataMappingNoBdfiodFloor: DataCleaningConfig = {
        ...dataMappingConfig!,
        property_cols: {
          ...dataMappingConfig!.property_cols,
          bdfiod: { ...dataMappingConfig!.property_cols.bdfiod, conversion_formula: 'x', min_val: 0 },
        },
      };
      const results = await vdl.getDataPreview(entityManager, dataMappingNoBdfiodFloor, fileId!);
      const resultBdfi33 = results.map(r => parseFloat(r.bdfi33 as string)).filter(n => !isNaN(n));
      // Both -999 rows (10085, 10087) should be cleaned to NULL instead of kept as the literal sentinel.
      expect(resultBdfi33.filter(n => n === OUTSIDE_LOD_VALUE).length).toBe(0);
      const stats = await vdl.getDataPreviewStats(entityManager, dataMappingNoBdfiodFloor, fileId!);
      const belowLodDeletion = stats.cell_deletions.find(d => d.reason === CellDeleteReason.BELOW_LOD && d.property === 'bdfi33');
      expect(belowLodDeletion).toBeDefined();
      expect(belowLodDeletion!.count).toBe(2);
    });
    it('should still report negative_value (not below_lod) for genuine negative property values', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      // Same rationale as above: relax bdfiod's floor so rows 10088/10089 survive on bdfiod
      // and their bdfi33 negative-value reason is visible in the stats.
      const dataMappingNoBdfiodFloor: DataCleaningConfig = {
        ...dataMappingConfig!,
        property_cols: {
          ...dataMappingConfig!.property_cols,
          bdfiod: { ...dataMappingConfig!.property_cols.bdfiod, conversion_formula: 'x', min_val: 0 },
        },
      };
      const stats = await vdl.getDataPreviewStats(entityManager, dataMappingNoBdfiodFloor, fileId!);
      // bdfi33 raw data has two genuine negative (non-sentinel) values: -2 (10088) and -3 (10089).
      const negativeDeletion = stats.cell_deletions.find(d => d.reason === CellDeleteReason.NEGATIVE_VALUE && d.property === 'bdfi33');
      expect(negativeDeletion).toBeDefined();
      expect(negativeDeletion!.count).toBe(2);
    });
    describe('conversion formulas', () => {
      const withBdfi33Formula = (conversion_formula: string): DataCleaningConfig => ({
        ...dataMappingConfig!,
        property_cols: {
          ...dataMappingConfig!.property_cols,
          // Relaxed for the same reason as above, so rows survive on bdfiod and bdfi33's reasons show
          bdfiod: { ...dataMappingConfig!.property_cols.bdfiod, conversion_formula: 'x', min_val: 0 },
          bdfi33: { ...dataMappingConfig!.property_cols.bdfi33, conversion_formula, min_val: 0 },
        },
      });

      it('checks the sign of the converted value, so negative log values with a positive conversion are kept', async () => {
        const vdl = new VectorDataLoad();
        const entityManager = await getEntityManager();
        // Ksat from log10(cm/day): -2 and -3 (rows 10088, 10089) convert to small positive cm/h values
        const stats = await vdl.getDataPreviewStats(entityManager, withBdfi33Formula('10^x * 0.041667'), fileId!);
        expect(stats.cell_deletions.find(d => d.reason === CellDeleteReason.NEGATIVE_VALUE && d.property === 'bdfi33')).toBeUndefined();
        expect(stats.cell_deletions.find(d => d.reason === CellDeleteReason.BELOW_LOD && d.property === 'bdfi33')!.count).toBe(2);
      });

      it('reports values the formula cannot compute as not convertible, without failing the query', async () => {
        const vdl = new VectorDataLoad();
        const entityManager = await getEntityManager();
        const results = await vdl.getDataPreview(entityManager, withBdfi33Formula('x / (x - x)'), fileId!);
        expect(results.map(r => r.bdfi33).filter(v => v !== null)).toEqual([]);

        const stats = await vdl.getDataPreviewStats(entityManager, withBdfi33Formula('x / (x - x)'), fileId!);
        const notConvertible = stats.cell_deletions.find(d => d.reason === CellDeleteReason.NOT_CONVERTIBLE && d.property === 'bdfi33');
        expect(notConvertible!.count).toBeGreaterThan(0);
        // The outside-LOD marker is still recognised on the raw value, before any conversion
        expect(stats.cell_deletions.find(d => d.reason === CellDeleteReason.BELOW_LOD && d.property === 'bdfi33')!.count).toBe(2);
      });

      it('reports a stored formula outside the grammar as not convertible rather than failing', async () => {
        const vdl = new VectorDataLoad();
        const entityManager = await getEntityManager();
        const stats = await vdl.getDataPreviewStats(entityManager, withBdfi33Formula('x / BD'), fileId!);
        expect(
          stats.cell_deletions.find(d => d.reason === CellDeleteReason.NOT_CONVERTIBLE && d.property === 'bdfi33')!.count,
        ).toBeGreaterThan(0);
      });

      describe('Reference values', () => {
        // bdfiod is the File's bulk density column, so it can supply BulDfine; bdfi33 converts with it
        const withReferences = (bdfiod: Partial<PropertyCleaningConfig> = {}): DataCleaningConfig => {
          const config = withBdfi33Formula('x / {soil_properties:BulDfine}');
          config.property_cols.bdfi33 = { ...config.property_cols.bdfi33, max_val: 1e6 };
          config.property_cols.bdfiod = { ...config.property_cols.bdfiod, property_code: 'BulDfine', ...bdfiod };
          return config;
        };
        // The same limits with no conversion, to compare against
        const identity = (): DataCleaningConfig => {
          const config = withBdfi33Formula('x');
          config.property_cols.bdfi33 = { ...config.property_cols.bdfi33, max_val: 1e6 };
          return config;
        };
        /** Equal up to the rounding of both sides to 3 decimals before and after dividing. */
        const expectClose = (actual: unknown, expected: number) =>
          expect(Math.abs(Number(actual) - expected)).toBeLessThanOrEqual(5e-3 + 5e-3 * Math.abs(expected));

        /** Gives every row of the File a map value for BulDfine. */
        const fillFromMap = async (value: number, rasterLayerId: string = randomUUID()) => {
          const entityManager = await getEntityManager();
          await createReferenceTable(entityManager, fileId!);
          const rows: { record_id: number }[] = await entityManager.query(
            `SELECT record_id FROM ${process.env.POSTGRES_SCHEMA}.${getRawTableName(fileId!)}`,
          );
          await insertReferenceValues(
            entityManager,
            fileId!,
            'BulDfine',
            rows.map(r => ({ recordId: Number(r.record_id), value, rasterLayerId })),
          );
        };

        const converted33 = (stats: CleaningReport) =>
          stats.modifications.find(m => m.reason === CellModifyReason.UNIT_CONVERTED && m.property === 'bdfi33');

        it("uses the File's own value when it passes cleaning", async () => {
          const vdl = new VectorDataLoad();
          const entityManager = await getEntityManager();
          await createReferenceTable(entityManager, fileId!);
          const before = new Map((await vdl.getDataPreview(entityManager, identity(), fileId!)).map(r => [r.record_id, r]));
          const after = await vdl.getDataPreview(entityManager, withReferences(), fileId!);

          let compared = 0;
          for (const row of after) {
            const raw = before.get(row.record_id);
            if (raw?.bdfi33 == null || raw.bdfiod == null) continue;
            expectClose(row.bdfi33, Number(raw.bdfi33) / Number(raw.bdfiod));
            compared++;
          }
          expect(compared).toBeGreaterThan(0);
        });

        it("falls back to the map when the File's own value fails cleaning", async () => {
          const vdl = new VectorDataLoad();
          const entityManager = await getEntityManager();
          await fillFromMap(2);
          const before = new Map((await vdl.getDataPreview(entityManager, identity(), fileId!)).map(r => [r.record_id, r]));
          // No bulk density value of the File reaches this minimum
          const after = await vdl.getDataPreview(entityManager, withReferences({ min_val: 1e9 }), fileId!);

          let compared = 0;
          for (const row of after) {
            const raw = before.get(row.record_id);
            if (raw?.bdfi33 == null) continue;
            expectClose(row.bdfi33, Number(raw.bdfi33) / 2);
            compared++;
          }
          expect(compared).toBeGreaterThan(0);
        });

        it('never takes a value from a column whose own conversion needs a Reference value', async () => {
          const vdl = new VectorDataLoad();
          const entityManager = await getEntityManager();
          await fillFromMap(2);
          const before = new Map((await vdl.getDataPreview(entityManager, identity(), fileId!)).map(r => [r.record_id, r]));
          const after = await vdl.getDataPreview(
            entityManager,
            withReferences({ conversion_formula: 'x * {soil_properties:Other}' }),
            fileId!,
          );

          let compared = 0;
          for (const row of after) {
            const raw = before.get(row.record_id);
            if (raw?.bdfi33 == null) continue;
            // The map's 2, even where bdfiod holds a value
            expectClose(row.bdfi33, Number(raw.bdfi33) / 2);
            compared++;
          }
          expect(compared).toBeGreaterThan(0);
        });

        it('reports cells as not convertible when neither the File nor a map has a value', async () => {
          const vdl = new VectorDataLoad();
          const entityManager = await getEntityManager();
          await createReferenceTable(entityManager, fileId!);
          const stats = await vdl.getDataPreviewStats(entityManager, withBdfi33Formula('x / {soil_properties:BulDfine}'), fileId!);
          expect(
            stats.cell_deletions.find(d => d.reason === CellDeleteReason.NOT_CONVERTIBLE && d.property === 'bdfi33')!.count,
          ).toBeGreaterThan(0);
          expect(converted33(stats)).toBeUndefined();
        });

        it('adds no reference_values stage when no conversion needs a Reference value', () => {
          const without = buildCleaningCte(identity(), fileId!);
          expect(without.cte).not.toContain('reference_values');
          expect(without.hasReferenceSources).toBe(false);

          const withRefs = buildCleaningCte(withReferences(), fileId!);
          expect(withRefs.cte).toContain('reference_values AS MATERIALIZED');
          expect(withRefs.hasReferenceSources).toBe(true);
        });

        it('counts the converted values of each column by where their Reference value came from', async () => {
          const vdl = new VectorDataLoad();
          const entityManager = await getEntityManager();

          await createReferenceTable(entityManager, fileId!);
          const fromFile = converted33(await vdl.getDataPreviewStats(entityManager, withReferences(), fileId!));
          expect(fromFile!.count).toBeGreaterThan(0);
          expect(fromFile!.references).toEqual([{ property: 'BulDfine', source: 'file', count: fromFile!.count }]);

          const layer = await addRasterData();
          await fillFromMap(2, layer.id);
          const fromMap = converted33(await vdl.getDataPreviewStats(entityManager, withReferences({ min_val: 1e9 }), fileId!));
          expect(fromMap!.count).toBeGreaterThan(0);
          expect(fromMap!.references).toEqual([
            {
              property: 'BulDfine',
              source: { raster_layer_id: layer.id, dataset: layer.dataset.slug, dataset_name: layer.dataset.name },
              count: fromMap!.count,
            },
          ]);
        });
      });

      it("binds {metadata:depth} to the row's layer thickness in cm", async () => {
        const vdl = new VectorDataLoad();
        const entityManager = await getEntityManager();
        const raw = await vdl.getDataPreview(entityManager, withBdfi33Formula('x'), fileId!);
        const perDepth = await vdl.getDataPreview(entityManager, withBdfi33Formula('x / {metadata:depth}'), fileId!);
        const rawById = new Map(raw.map(r => [r.record_id, r]));

        let compared = 0;
        for (const row of perDepth) {
          const before = rawById.get(row.record_id);
          if (row.bdfi33 == null || before?.bdfi33 == null) continue;
          const thickness = row.max_depth! - row.min_depth!;
          // Both previews round to 3 decimals, so they can differ in the third
          expect(Number(row.bdfi33)).toBeCloseTo(Number(before.bdfi33) / thickness, 2);
          compared++;
        }
        expect(compared).toBeGreaterThan(0);
      });

      it('binds {procedure:extraction_ratio} to the ratio of the mapped Procedure', async () => {
        const vdl = new VectorDataLoad();
        const entityManager = await getEntityManager();
        const withRatio = (extraction_ratio: number | null): DataCleaningConfig => {
          const config = withBdfi33Formula('x * {procedure:extraction_ratio}');
          config.property_cols.bdfi33 = { ...config.property_cols.bdfi33, extraction_ratio };
          return config;
        };
        const bdfi33 = (rows: SoilRecord[]) => rows.map(r => [r.record_id, r.bdfi33]);

        // Relaxed limits so the larger values are not deleted as out of range
        const relaxed = (config: DataCleaningConfig): DataCleaningConfig => {
          config.property_cols.bdfi33 = { ...config.property_cols.bdfi33, max_val: 1e6 };
          return config;
        };
        const byRatio = await vdl.getDataPreview(entityManager, relaxed(withRatio(2.5)), fileId!);
        const byNumber = await vdl.getDataPreview(entityManager, relaxed(withBdfi33Formula('x * 2.5')), fileId!);
        expect(bdfi33(byRatio)).toEqual(bdfi33(byNumber));
        expect(byRatio.some(r => r.bdfi33 != null)).toBe(true);

        // No usable ratio: every value is not convertible
        const stats = await vdl.getDataPreviewStats(entityManager, withRatio(null), fileId!);
        expect(
          stats.cell_deletions.find(d => d.reason === CellDeleteReason.NOT_CONVERTIBLE && d.property === 'bdfi33')!.count,
        ).toBeGreaterThan(0);
      });

      it("ignores the Procedure's ratio when the formula doesn't use it", async () => {
        // An unused query parameter has no type Postgres can work out, and failed the whole query
        const vdl = new VectorDataLoad();
        const entityManager = await getEntityManager();
        const bdfi33 = (rows: SoilRecord[]) => rows.map(r => [r.record_id, r.bdfi33]);
        for (const formula of ['x', 'x * 0.1']) {
          const config = withBdfi33Formula(formula);
          config.property_cols.bdfi33 = { ...config.property_cols.bdfi33, extraction_ratio: 2.5 };
          const withRatio = await vdl.getDataPreview(entityManager, config, fileId!);
          const withoutRatio = await vdl.getDataPreview(entityManager, withBdfi33Formula(formula), fileId!);
          expect(bdfi33(withRatio)).toEqual(bdfi33(withoutRatio));
          await expect(vdl.getDataPreviewStats(entityManager, config, fileId!)).resolves.toBeDefined();
        }
      });

      it('gives a point no {metadata:area}, so its cells are not convertible', async () => {
        const vdl = new VectorDataLoad();
        const entityManager = await getEntityManager();
        const results = await vdl.getDataPreview(entityManager, withBdfi33Formula('x / {metadata:area}'), fileId!);
        expect(results.map(r => r.bdfi33).filter(v => v != null)).toEqual([]);
      });

      it('reports the cells of a COMPLEX conversion saved with no formula as not convertible, not as raw values', async () => {
        // A mapping saved before postDataMapping refused such conversions
        const config = withBdfi33Formula('');
        config.property_cols.bdfi33 = { ...config.property_cols.bdfi33, conversion_type: UnitConversionType.COMPLEX };
        const vdl = new VectorDataLoad();
        const entityManager = await getEntityManager();
        const results = await vdl.getDataPreview(entityManager, config, fileId!);
        expect(results.map(r => r.bdfi33).filter(v => v !== null)).toEqual([]);
        const stats = await vdl.getDataPreviewStats(entityManager, config, fileId!);
        expect(
          stats.cell_deletions.find(d => d.reason === CellDeleteReason.NOT_CONVERTIBLE && d.property === 'bdfi33')!.count,
        ).toBeGreaterThan(0);
      });
    });
    describe('categorical properties', () => {
      const classes = {
        '0': { label: 'None' },
        '1': { label: 'Clay' },
        '8': { label: 'Silty Loam', aliases: ['Silt Loam', 'SiL'] },
      };
      // Raw value → [cleaned code, cell delete reason, modify reasons]
      type CleaningCase = [string | null, number | null, string | null, string[] | null];
      const cases: CleaningCase[] = [
        ['1', 1, null, null],
        ['8.000', 8, null, null],
        [' 8 ', 8, null, null],
        [' 8.000 ', 8, null, null],
        [' 13 ', null, CellDeleteReason.UNKNOWN_CLASS, null],
        ['0', 0, null, null],
        ['Clay', 1, null, [CellModifyReason.LABEL_RESOLVED]],
        ['  silty   LOAM ', 8, null, [CellModifyReason.LABEL_RESOLVED]],
        ['SiL', 8, null, [CellModifyReason.LABEL_RESOLVED]],
        ['13', null, CellDeleteReason.UNKNOWN_CLASS, null],
        ['1.5', null, CellDeleteReason.UNKNOWN_CLASS, null],
        ['Mud', null, CellDeleteReason.UNKNOWN_CLASS, null],
        [String(OUTSIDE_LOD_VALUE), null, CellDeleteReason.BELOW_LOD, null],
        [' ', null, null, null],
        [null, null, null, null],
      ];
      // Whitespace that btrim alone would keep. A list of its own because each case takes one raw
      // row, and the fixture has too few rows for both lists together.
      const whitespaceCases: CleaningCase[] = [
        ['Clay\t', 1, null, [CellModifyReason.LABEL_RESOLVED]],
        ['\tClay', 1, null, [CellModifyReason.LABEL_RESOLVED]],
        ['Silt Loam\n', 8, null, [CellModifyReason.LABEL_RESOLVED]],
        ['Silt\u00a0Loam\u00a0', 8, null, [CellModifyReason.LABEL_RESOLVED]],
        ['8\r', 8, null, null],
        ['\t', null, null, null],
      ];

      /** Puts one case per raw row into a text column `tex`, mapped as a categorical property. */
      const withTextureColumn = async (rawCases: CleaningCase[] = cases) => {
        const entityManager = await getEntityManager();
        const table = `${process.env.POSTGRES_SCHEMA}.${getRawTableName(fileId!)}`;
        const recordIds: number[] = (
          await entityManager.query(`SELECT record_id FROM ${table} ORDER BY record_id LIMIT $1`, [rawCases.length])
        ).map((r: { record_id: string }) => Number(r.record_id));
        await entityManager.query(`ALTER TABLE ${table} ADD COLUMN tex text`);
        for (const [i, [raw]] of rawCases.entries()) {
          await entityManager.query(`UPDATE ${table} SET tex = $1 WHERE record_id = $2`, [raw, recordIds[i]]);
        }
        const config: DataCleaningConfig = {
          ...dataMappingConfig!,
          property_cols: { ...dataMappingConfig!.property_cols, tex: { property_id: 'texture-id', classes } },
        };
        return { entityManager, config, recordIds };
      };

      /** Cleans one raw row per case and checks each against its expected outcome. */
      const expectCleaned = async (rawCases: CleaningCase[]) => {
        const { entityManager, config, recordIds } = await withTextureColumn(rawCases);
        const { cte, values } = buildCleaningCte(config, fileId!);
        const rows: Array<{ record_id: string; tex_cleaned: string | null; cell_delete_reasons: any; cell_modify_reasons: any }> =
          await entityManager.query(
            `${cte} SELECT record_id, tex_cleaned, cell_delete_reasons, cell_modify_reasons FROM cleaning_result WHERE record_id = ANY($${values.length + 1})`,
            [...values, recordIds],
          );
        const byId = new Map(rows.map(r => [Number(r.record_id), r]));

        for (const [i, [raw, code, deleteReason, modifyReasons]] of rawCases.entries()) {
          const row = byId.get(recordIds[i]!)!;
          expect({ raw, code: row.tex_cleaned === null ? null : Number(row.tex_cleaned) }).toEqual({ raw, code });
          expect({ raw, deleteReason: row.cell_delete_reasons?.tex ?? null }).toEqual({ raw, deleteReason });
          expect({ raw, modifyReasons: row.cell_modify_reasons?.tex ?? null }).toEqual({ raw, modifyReasons });
        }
      };

      it('resolves codes, labels and aliases to class codes, and reports anything else as unknown_class', async () => {
        await expectCleaned(cases);
      });

      it('collapses tabs, line breaks and no-break spaces the way the class lookup normalizes labels', async () => {
        await expectCleaned(whitespaceCases);
      });

      it('never applies the numeric rules to class codes', async () => {
        const { entityManager, config } = await withTextureColumn();
        // A floor above every code, and a formula: either would reject or change codes if applied.
        config.property_cols.tex = { ...config.property_cols.tex!, min_val: 100, conversion_formula: 'x*10' };
        const { cte, values } = buildCleaningCte(config, fileId!);
        const [{ codes }] = await entityManager.query(
          `${cte} SELECT array_agg(DISTINCT tex_cleaned::int ORDER BY tex_cleaned::int) AS codes FROM cleaning_result WHERE tex_cleaned IS NOT NULL`,
          values,
        );
        expect(codes).toEqual([0, 1, 8]);
      });
    });

    it('should scale OOB threshold by conversion formula when original_unit is %', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      // With original_unit='%' and formula x*100 max val should be 100*100 - one value OOB, two valid ones.
      const dataMappingOriginalPercent: DataCleaningConfig = {
        ...dataMappingConfig!,
        property_cols: {
          ...dataMappingConfig?.property_cols,
          bdfi33: {
            ...dataMappingConfig!.property_cols.bdfi33,
            original_unit: '%',
            standard_unit: 'g/kg',
            conversion_formula: 'x*100',
            max_val: undefined,
          },
        },
      };
      const results = await vdl.getDataPreview(entityManager, dataMappingOriginalPercent, fileId!);
      const resultBdfi33 = results.map(r => parseFloat(r.bdfi33 as string)).filter(n => !isNaN(n) && n !== OUTSIDE_LOD_VALUE);
      expect(resultBdfi33.length).toBe(2);
      const stats = await vdl.getDataPreviewStats(entityManager, dataMappingOriginalPercent, fileId!);
      expect(stats.cell_deletions.find(d => d.reason === CellDeleteReason.OOB && d.property === 'bdfi33')).toBeDefined();
      expect(stats.cell_deletions.find(d => d.reason === CellDeleteReason.OOB && d.property === 'bdfi33')!.count).toBe(1);
    });

    it('should keep only the dominant data type and report the rest as mixed_data_type', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      const table = getRawTableName(fileId!);
      // Points dominate the fixture; add polygons plus an unsupported geometry type
      await entityManager.query(`ALTER TABLE ${table} ALTER COLUMN geometry TYPE public.geometry`);
      await entityManager.query(`INSERT INTO ${table} (record_id, geometry) VALUES
        (20001, 'SRID=4326;POLYGON ((0 0, 0 1, 1 1, 1 0, 0 0))'::public.geometry),
        (20002, 'SRID=4326;POLYGON ((2 2, 2 3, 3 3, 3 2, 2 2))'::public.geometry),
        (20003, 'SRID=4326;LINESTRING (0 0, 1 1)'::public.geometry)`);
      const results = await vdl.getDataPreview(entityManager, dataMappingConfig!, fileId!);
      expect(results.length).toBe(6);
      expect(results.every(r => Number(r.record_id) < 20000)).toBe(true);
      const stats = await vdl.getDataPreviewStats(entityManager, dataMappingConfig!, fileId!);
      // mixed_data_type wins over every other delete reason, so all 3 added rows land there
      expect(stats.row_deletions.find(rd => rd.reason === RowDeleteReason.MIXED_DATA_TYPE)?.count).toBe(3);
    });

    it('should break data type ties in favour of point and never let unsupported types win', async () => {
      const vdl = new VectorDataLoad();
      const entityManager = await getEntityManager();
      const tieFileId = randomUUID();
      const table = getRawTableName(tieFileId);
      await entityManager.query(`CREATE TABLE ${table} (record_id int PRIMARY KEY, myprop float8, geometry public.geometry)`);
      // 2 points vs 2 polygons (tie) plus 3 linestrings (a plurality, but unsupported)
      await entityManager.query(`INSERT INTO ${table} (record_id, myprop, geometry) VALUES
        (1, 1.5, 'SRID=4326;POINT (10 10)'::public.geometry),
        (2, 2.5, 'SRID=4326;POINT (20 20)'::public.geometry),
        (3, 3.5, 'SRID=4326;POLYGON ((0 0, 0 1, 1 1, 1 0, 0 0))'::public.geometry),
        (4, 4.5, 'SRID=4326;POLYGON ((2 2, 2 3, 3 3, 3 2, 2 2))'::public.geometry),
        (5, 5.5, 'SRID=4326;LINESTRING (0 0, 1 1)'::public.geometry),
        (6, 6.5, 'SRID=4326;LINESTRING (1 1, 2 2)'::public.geometry),
        (7, 7.5, 'SRID=4326;LINESTRING (2 2, 3 3)'::public.geometry)`);
      const config: DataCleaningConfig = { metadata_cols: {}, property_cols: { myprop: { property_id: 'test-prop' } } };
      const results = await vdl.getDataPreview(entityManager, config, tieFileId);
      expect(results.map(r => Number(r.record_id)).sort()).toEqual([1, 2]);
      results.forEach(r => expect(r.geometry.type).toBe('Point'));
      const stats = await vdl.getDataPreviewStats(entityManager, config, tieFileId);
      expect(stats.row_deletions.find(rd => rd.reason === RowDeleteReason.MIXED_DATA_TYPE)?.count).toBe(5);
    });
  });
  it('Data preview and stats should handle files with >50 columns', async () => {
    const { fileId, dataMappingId } = await addSyntheticIngestionDataManyCols();
    const vdl = new VectorDataLoad();
    const entityManager = await getEntityManager();
    const mockToken = {
      scope: 'mock-scope',
      raw: 'raw-auth-token',
      email: 'mock-email',
      isDataAdmin: true,
      isSuperAdmin: false,
      isInternalRequest: false,
    };
    const requestData: RequestData = {
      entityManager,
      token: mockToken,
      entitlements: {},
    };
    const service = new DataMappingService();
    const dataMappingConfig = await service.parseDataMapping(requestData, dataMappingId);
    const results = await vdl.getDataPreview(entityManager, dataMappingConfig, fileId!);
    // Keeps all mapped property columns plus 8 fixed fields in SoilRecord + cursor
    expect(Object.keys(results[0]).length).toBe(Object.keys(dataMappingConfig.property_cols).length + 9);
    const stats = await vdl.getDataPreviewStats(entityManager, dataMappingConfig, fileId!);
    expect(stats).toBeDefined();
  });
  it('rawRecordToDataModel should create new features, layers, dataset_layers and observations', async () => {
    const { dataset, file, dataMapping } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    const vdl = new VectorDataLoad();
    const entityManager = await getEntityManager();
    const mockToken = {
      sub: 'mock-sub',
      scope: 'mock-scope',
      raw: 'raw-auth-token',
      email: 'mock-email',
      isDataAdmin: true,
      isSuperAdmin: false,
      isInternalRequest: false,
    };
    const requestData: RequestData = {
      entityManager,
      token: mockToken,
      entitlements: {},
    };
    const service = new DataMappingService();
    const dataMappingConfig = await service.parseDataMapping(requestData, dataMapping.id);
    const record = (await vdl.getDataPreview(entityManager, dataMappingConfig, file.id, 1, false))[0] as SoilRecord;
    await vdl.rawRecordToDataModel(entityManager, dataMappingConfig, record, dataset.id);
    const features = await entityManager.find(FeatureEntity);
    expect(features.length).toBeGreaterThan(0);
    const layers = await entityManager.find(LayerEntity);
    expect(layers.length).toBeGreaterThan(0);
    const datasetLayers = await entityManager.find(DatasetLayerEntity);
    expect(datasetLayers.length).toBeGreaterThan(0);
    const observations = await entityManager.find(ObservationEntity);
    expect(observations.length).toBeGreaterThan(0);
  });
  it('rawRecordToDataModel stores one observation for two columns of one property that hold the same value', async () => {
    const { dataset, file, dataMapping } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
    const vdl = new VectorDataLoad();
    const entityManager = await getEntityManager();
    const requestData: RequestData = {
      entityManager,
      token: {
        sub: 'mock-sub',
        scope: 'mock-scope',
        raw: 'raw-auth-token',
        email: 'mock-email',
        isDataAdmin: true,
        isSuperAdmin: false,
        isInternalRequest: false,
      },
      entitlements: {},
    };
    const config = await new DataMappingService().parseDataMapping(requestData, dataMapping.id);
    const preview = (await vdl.getDataPreview(entityManager, config, file.id, 1, false))[0] as SoilRecord;
    // Three columns mapped the same way: two with the same value written differently, one with another
    const [column, property] = Object.entries(config.property_cols)[0]!;
    const twiceConfig = { ...config, property_cols: { [column]: property, twin: property, other: property } };
    const record = {
      geometry: preview.geometry,
      min_depth: preview.min_depth,
      max_depth: preview.max_depth,
      [column]: '6.8',
      twin: '6.80',
      other: '7.1',
    } as unknown as SoilRecord;
    const observationsBefore = await entityManager.count(ObservationEntity);

    await vdl.rawRecordToDataModel(entityManager, twiceConfig, record, dataset.id);

    expect(await entityManager.count(ObservationEntity)).toBe(observationsBefore + 2);
  });
  it('numericKey gives one key to a number however it is written', () => {
    expect(['6.80', '06.8', 6.8, ' 6.8 ', '6.8e0'].map(numericKey)).toEqual(['6.8', '6.8', '6.8', '6.8', '6.8']);
    expect(['10', '10.0', '-0.50', '-0', '0.0'].map(numericKey)).toEqual(['10', '10', '-0.5', '0', '0']);
  });
  it('rawRecordToDataModel with missing metadata columns should insert null for these fields but keep 0 value metadata', async () => {
    const { dataset, file, dataMapping } = await addSyntheticIngestionData({
      ...syntheticIngestionDataOptions,
      columnMapping: {
        upper_depth: 'min_depth',
        lower_depth: 'max_depth',
        date: 'sampling_date',
        licence: 'license',
        bdfi33: {
          property_name: 'Bulk Density',
        },
        bdfiod: {
          property_name: 'Bulk Density 2',
        },
        drop_records: [10136, 10137],
      },
    });
    const vdl = new VectorDataLoad();
    const entityManager = await getEntityManager();
    const mockToken = {
      sub: 'mock-sub',
      scope: 'mock-scope',
      raw: 'raw-auth-token',
      email: 'mock-email',
      isDataAdmin: true,
      isSuperAdmin: false,
      isInternalRequest: false,
    };
    const requestData: RequestData = {
      entityManager,
      token: mockToken,
      entitlements: {},
    };
    const service = new DataMappingService();
    const dataMappingConfig = await service.parseDataMapping(requestData, dataMapping.id);
    const records = (await vdl.getDataPreview(entityManager, dataMappingConfig, file.id, 20, false)) as SoilRecord[];
    const promises = records.map(async record => await vdl.rawRecordToDataModel(entityManager, dataMappingConfig, record, dataset.id));
    await Promise.all(promises);
    const layers = await entityManager.find(LayerEntity);
    expect(layers.length).toBeGreaterThan(0);
    // Horizon not specified in column mapping:
    expect(layers.map(l => l.horizon).filter(e => e !== null).length).toBe(0);
    // Min depth with value 0 should be kept as value 0 (4 occurrences):
    expect(layers.map(l => l.min_depth).filter(e => e === 0).length).toBe(4);
  });
});
