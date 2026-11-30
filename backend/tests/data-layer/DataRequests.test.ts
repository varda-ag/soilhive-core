import { describe, it, expect } from '@jest/globals';
import { v4 as uuidv4 } from 'uuid';
import { stageObservations, stageScores, toDataRequestParameters } from '../../src/data-layer/DataRequests';
import { UnitRanks } from '../../src/data-layer/UnitMembership';
import { writeSoilIndexRun } from '../../src/data-layer/SoilIndex';
import { samplingRangeOf } from '../../src/jobs/soil-indexes/samplingRange';
import { SoilIndexFeature } from '../../src/jobs/soil-indexes/types';
import { getEntityManager } from '../../src/utils/data-source';
import { getPolygonFromBbox } from '../../src/utils/geometry';
import {
  addCategory,
  addDataset,
  addDatasetLayer,
  addFeatures,
  addLayer,
  addObservations,
  addProcedure,
  addSoilProperty,
} from '../../src/utils/mock';
import FilterService from '../../src/services/FilterService';
import { GISDataType } from '../../src/types/data';
import { RequestData } from '../../src/interfaces/RequestData';
import { DataRequestJob } from '../../src/interfaces/Job';
import {
  ClassMethod,
  CorrelationMeasure,
  DepthRanges,
  JobQueues,
  SoilIndexType,
  StatisticsType,
  ValueType,
  VariableType,
} from '../../src/types/enums';

// The one mapping from job data to what a caller reads back, shared by the row the processor writes
// and the response served while the job lives (docs/adr/0037).
describe('toDataRequestParameters', () => {
  const baseJob = (overrides: Partial<DataRequestJob> = {}): DataRequestJob =>
    ({
      type: JobQueues.DATA_REQUESTS,
      statistics_type: StatisticsType.DESCRIPTIVE,
      filter_id: '960ee487-a6bd-4da8-8ef0-da6ef23d0e80',
      created_by: 'someone@example.com',
      isDataAdmin: true,
      isSuperAdmin: true,
      anonymous: true,
      progress_percentage: 42,
      progress_description: 'Computing',
      ...overrides,
    }) as DataRequestJob;

  it('never carries the submitter, their privilege, or job bookkeeping', () => {
    const keys = Object.keys(toDataRequestParameters(baseJob()));
    for (const key of ['type', 'created_by', 'isDataAdmin', 'isSuperAdmin', 'anonymous', 'progress_percentage', 'progress_description']) {
      expect(keys).not.toContain(key);
    }
  });

  it('defaults the resolved half when no unit has been resolved yet', () => {
    expect(toDataRequestParameters(baseJob())).toEqual({
      statistics_type: StatisticsType.DESCRIPTIVE,
      filter_id: '960ee487-a6bd-4da8-8ef0-da6ef23d0e80',
      derived_filter_id: null,
      unit_count: 0,
      units: [],
    });
  });

  it('keeps every optional parameter that was given and the resolved units', () => {
    const units = [{ unit_id: 'u1', label: 'A', area_m2: 1, raster_filtered: false }] as unknown as DataRequestJob['units'];
    const result = toDataRequestParameters(
      baseJob({
        file_id: 'file-1',
        label_field: 'name',
        dataset_ids: ['ds-a'],
        variable: { type: VariableType.SOIL_PROPERTY, id: 'ph' },
        time_aggregation: 'none',
        derived_filter_id: 'derived-1',
        unit_count: 1,
        units,
      }),
    );
    expect(result).toEqual({
      statistics_type: StatisticsType.DESCRIPTIVE,
      filter_id: '960ee487-a6bd-4da8-8ef0-da6ef23d0e80',
      file_id: 'file-1',
      label_field: 'name',
      dataset_ids: ['ds-a'],
      variable: { type: VariableType.SOIL_PROPERTY, id: 'ph' },
      time_aggregation: 'none',
      derived_filter_id: 'derived-1',
      unit_count: 1,
      units,
    });
  });

  it('keeps a generated-classes request as submitted', () => {
    const result = toDataRequestParameters(
      baseJob({ statistics_type: StatisticsType.CLASS_DISTRIBUTION, class_count: 8, class_method: ClassMethod.QUANTILE }),
    );
    expect(result).toMatchObject({ class_count: 8, class_method: ClassMethod.QUANTILE });
    expect(result).not.toHaveProperty('classes');
  });

  it('keeps the class-distribution parameters, so the row says what the percentages are of', () => {
    const classes = [
      { name: 'Acid', max: 6.5 },
      { name: 'Alkaline', min: 6.5 },
    ];
    const result = toDataRequestParameters(
      baseJob({
        statistics_type: StatisticsType.CLASS_DISTRIBUTION,
        variable: { type: VariableType.SOIL_PROPERTY, id: 'ph' },
        classes,
        time_aggregation: 3,
        depth_ranges: DepthRanges.STANDARD,
        value_type: ValueType.COUNT,
      }),
    );
    expect(result).toMatchObject({
      statistics_type: StatisticsType.CLASS_DISTRIBUTION,
      variable: { type: VariableType.SOIL_PROPERTY, id: 'ph' },
      classes,
      time_aggregation: 3,
      depth_ranges: DepthRanges.STANDARD,
      value_type: ValueType.COUNT,
    });
  });
});

describe('toDataRequestParameters — correlation', () => {
  it('keeps both axes and the measure, so a reader can name the axes', () => {
    const result = toDataRequestParameters({
      type: JobQueues.DATA_REQUESTS,
      statistics_type: StatisticsType.CORRELATION,
      filter_id: 'f',
      variable_x: { type: VariableType.SOIL_PROPERTY, id: 'clay' },
      variable_y: { type: VariableType.SOIL_PROPERTY, id: 'soc' },
      measure: CorrelationMeasure.MEDIAN,
      depth_ranges: DepthRanges.STANDARD,
      time_aggregation: 3,
    } as DataRequestJob);
    expect(result).toMatchObject({
      variable_x: { type: VariableType.SOIL_PROPERTY, id: 'clay' },
      variable_y: { type: VariableType.SOIL_PROPERTY, id: 'soc' },
      measure: CorrelationMeasure.MEDIAN,
    });
  });
});

describe('stageObservations', () => {
  it('stages the Observations of every given Soil Property and of no other', async () => {
    const dataset = await addDataset('stage-two-ds', [-1, -1, 5, 5], GISDataType.POINT);
    const category = await addCategory('stage-two-cat');
    const [clay, soc, ph] = await Promise.all(
      ['stage-two-clay', 'stage-two-soc', 'stage-two-ph'].map(name => addSoilProperty(name, category.id)),
    );
    const [feature] = await addFeatures(GISDataType.POINT, [[1, 1]]);
    const layer = await addLayer(undefined, '2020', 0, 30, 'stage-two-h');
    const procedure = await addProcedure('stage-two-proc');
    for (const [property, value] of [
      [clay!, 1],
      [soc!, 2],
      [ph!, 3],
    ] as const) {
      const datasetLayer = await addDatasetLayer(dataset.id, layer.id, feature!.id, property.id);
      await addObservations([value], procedure.id, datasetLayer.id);
    }
    const entityManager = await getEntityManager();
    const { id: unitId } = await new FilterService().insertUserGeometry(
      { entityManager, entitlements: {} } as RequestData,
      getPolygonFromBbox([0, 0, 2, 2]),
    );

    const staged = await entityManager.transaction(async em => {
      await stageObservations(em, {
        filter: { geometryIds: [unitId], parameters: {}, area: 0 },
        unitIds: [unitId],
        datasetSlugs: [dataset.slug],
        soilPropertySlugs: [clay!.slug, soc!.slug],
        onPhase: async () => undefined,
        assertNotCancelled: async () => undefined,
      });
      return em.query('SELECT soil_property_slug, value FROM sst_obs ORDER BY value');
    });

    expect(staged).toEqual([
      { soil_property_slug: clay!.slug, value: 1 },
      { soil_property_slug: soc!.slug, value: 2 },
    ]);
  });

  // docs/adr/0083: overlapping Units share a Feature; Units that split the AOI never do.
  it('puts a Feature in every Unit it meets, or in exactly one when the Units split the AOI', async () => {
    const dataset = await addDataset('stage-split-ds', [-1, -1, 5, 5], GISDataType.POINT);
    const [feature] = await addFeatures(GISDataType.POINT, [[1.5, 1.5]]);

    const entityManager = await getEntityManager();
    const requestData = { entityManager, entitlements: {} } as RequestData;
    const unitIds = [
      (await new FilterService().insertUserGeometry(requestData, getPolygonFromBbox([0, 0, 2, 2]))).id,
      (await new FilterService().insertUserGeometry(requestData, getPolygonFromBbox([1, 1, 3, 3]))).id,
    ];
    const sorted = [...unitIds].sort();

    const membership = (splitAoi: UnitRanks | undefined) =>
      entityManager.transaction(async em => {
        await stageObservations(em, {
          filter: { geometryIds: unitIds, parameters: {}, area: 0 },
          unitIds,
          splitAoi,
          datasetSlugs: [dataset.slug],
          onPhase: async () => undefined,
          assertNotCancelled: async () => undefined,
        });
        return em.query('SELECT unit_id FROM sst_unit_features WHERE feature_id = $1 ORDER BY unit_id', [feature!.id]);
      });

    expect(await membership(undefined)).toEqual(sorted.map(unit_id => ({ unit_id })));
    // The rank decides, not the unit_id
    expect(
      await membership(
        new Map([
          [sorted[0]!, 2],
          [sorted[1]!, 1],
        ]),
      ),
    ).toEqual([{ unit_id: sorted[1] }]);
  });
});

// Two Units side by side, as two pixel values of one Raster Filter: A, value 20, west of x = 2, and
// B, value 10, east of it.
describe('when the Units split the AOI', () => {
  const splitUnits = async () => {
    const entityManager = await getEntityManager();
    const requestData = { entityManager, entitlements: {} } as RequestData;
    const a = (await new FilterService().insertUserGeometry(requestData, getPolygonFromBbox([0, 0, 2, 2]))).id;
    const b = (await new FilterService().insertUserGeometry(requestData, getPolygonFromBbox([2, 0, 4, 2]))).id;
    const ranks: UnitRanks = new Map([
      [a, 20],
      [b, 10],
    ]);
    return { entityManager, a, b, unitIds: [a, b], ranks };
  };

  it('puts a point on the edge in the lower pixel value, and a polygon in the Unit it overlaps most', async () => {
    const { entityManager, a, b, unitIds, ranks } = await splitUnits();
    const dataset = await addDataset('stage-edge-ds', [-1, -1, 5, 5], GISDataType.POINT);
    const [onEdge, inA] = await addFeatures(GISDataType.POINT, [
      [2, 0.75],
      [1.25, 0.75],
    ]);
    const [mostlyInA, touchingB] = await addFeatures(GISDataType.POLYGONAL, [
      getPolygonFromBbox([1.5, 0.25, 2.2, 0.5]).coordinates,
      getPolygonFromBbox([1, 1.25, 2, 1.5]).coordinates,
    ]);
    const featureIds = [onEdge, inA, mostlyInA, touchingB].map(feature => feature!.id);

    const staged: { unit_id: string; feature_id: string }[] = await entityManager.transaction(async em => {
      await stageObservations(em, {
        filter: { geometryIds: unitIds, parameters: {}, area: 0 },
        unitIds,
        splitAoi: ranks,
        datasetSlugs: [dataset.slug],
        onPhase: async () => undefined,
        assertNotCancelled: async () => undefined,
      });
      return em.query('SELECT unit_id, feature_id FROM sst_unit_features WHERE feature_id = ANY($1::uuid[])', [featureIds]);
    });

    const unitOf = new Map(staged.map(row => [row.feature_id, row.unit_id]));
    expect(staged).toHaveLength(4);
    expect(unitOf.get(onEdge!.id)).toBe(b);
    expect(unitOf.get(inA!.id)).toBe(a);
    // Though B has the lower value: overlap comes first
    expect(unitOf.get(mostlyInA!.id)).toBe(a);
    // Touching B's edge is no overlap with B
    expect(unitOf.get(touchingB!.id)).toBe(a);
  });

  it('places a score on the edge by the same rules', async () => {
    const { entityManager, a, b, unitIds, ranks } = await splitUnits();
    const run = uuidv4();
    const score = (lon: number, lat: number): SoilIndexFeature => ({
      type: 'Feature',
      id: a,
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: { value: 0.5, year: 2020 },
    });
    await writeSoilIndexRun(entityManager, run, SoilIndexType.CREA_INDEX, [score(2, 1), score(1, 1), score(3, 1)]);

    const staged = await entityManager.transaction(async em => {
      await stageScores(em, {
        run,
        unitIds,
        splitAoi: ranks,
        samplingRange: samplingRangeOf({}),
        onPhase: async () => undefined,
        assertNotCancelled: async () => undefined,
      });
      return em.query(
        `SELECT ST_X(s.pt) AS lon, u.unit_id
         FROM sst_unit_features u JOIN sst_scores s ON s.score_id = u.feature_id
         ORDER BY lon`,
      );
    });

    expect(staged).toEqual([
      { lon: 1, unit_id: a },
      { lon: 2, unit_id: b },
      { lon: 3, unit_id: b },
    ]);
  });
});
