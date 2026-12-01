import { describe, expect, it, beforeAll, beforeEach, afterAll, jest } from '@jest/globals';
import request from 'supertest';
import { app } from '../../src/app';
import { initPgBoss, PG_BOSS_SCHEMA, stopPgBoss } from '../../src/services/PgBoss';
import { DataRequestStatus, JobQueues, SoilIndexType, StatisticsType } from '../../src/types/enums';
import { v4 as uuidv4 } from 'uuid';
import { writeSoilIndexRun } from '../../src/data-layer/SoilIndex';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { sleep } from '../../src/utils/utils';
import { addLabelledRasterFilter, getDataAdminToken, getSuperAdminToken, getUserToken } from '../helper';
import { EVERYONE } from '../../src/constants/constants';
import * as BulkLoaderModule from '../../src/jobs/bulk-load/BulkLoader';
import { addCategory, addDataset, addFile, addSoilProperty, addUnpublishedDataset, linkMapping } from '../../src/utils/mock';
import { GISDataType } from '../../src/types/data';
import SoilPropertyEntity from '../../src/entities/SoilProperty';

const polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
      [0, 0],
    ],
  ],
};

const createFilter = async (geometries: object[], parameters: object = {}): Promise<string> => {
  const res = await request(app).post('/data-filters').send({ geometries, parameters }).expect(201);
  return res.body.id;
};

const submit = (body: object) => request(app).post('/data-requests').send(body);

/** A valid `descriptive` body over one shared Soil Property. */
const descriptive = async (filterId: string, extra: object = {}) => {
  const repo = (await getDataSource()).getRepository(SoilPropertyEntity);
  const property =
    (await repo.findOne({ where: { property_name: 'dr-route-prop' } })) ??
    (await addSoilProperty('dr-route-prop', (await addCategory('dr-route-cat')).id, 'pH'));
  return {
    statistics_type: StatisticsType.DESCRIPTIVE,
    filter_id: filterId,
    variable: { type: 'soil-property', id: property.slug },
    time_aggregation: 1,
    ...extra,
  };
};

/**
 * Drives a Run to `completed` by hand rather than by a worker, so that the state under test is the
 * point of the test, not a race with one.
 */
const finishRun = async (id: string, configId?: string): Promise<void> => {
  const entityManager = await getEntityManager();
  await entityManager.query(`UPDATE ${PG_BOSS_SCHEMA}.job SET state = 'completed', completed_on = now() WHERE id = $1`, [id]);
  await entityManager.query(
    `INSERT INTO data_requests ("id", "status", "request", "data", "message", "created_at", "completed_at")
     VALUES ($1, 'completed', $2::jsonb, $3::jsonb, NULL, now(), now())`,
    [
      id,
      JSON.stringify({
        statistics_type: 'descriptive',
        filter_id: 'f',
        ...(configId !== undefined ? { config_id: configId } : {}),
        derived_filter_id: null,
        unit_count: 0,
        units: [],
      }),
      JSON.stringify({ results: [], truncated: false }),
    ],
  );
};

describe('Testing /data-requests routes', () => {
  beforeAll(async () => {
    const dataSource = await getDataSource();
    await dataSource?.query(`DROP SCHEMA IF EXISTS ${PG_BOSS_SCHEMA} CASCADE;`);
    await initPgBoss();
    await sleep(2000);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await stopPgBoss();
  });

  describe('POST /data-requests', () => {
    it('accepts a request without a token and reports it as pending', async () => {
      const filterId = await createFilter([polygon]);
      const res = await submit(await descriptive(filterId, { time_aggregation: 'none' }));

      expect(res.statusCode).toBe(201);
      expect(res.body.status).toBe(DataRequestStatus.PENDING);
      expect(res.body.id).toEqual(expect.any(String));
      expect(res.body.request.time_aggregation).toBe('none');
      expect(res.body.request.statistics_type).toBe(StatisticsType.DESCRIPTIVE);
      // Not yet computed, so no answer and no failure.
      expect(res.body.data).toBeUndefined();
      expect(res.body.message).toBeNull();
    });

    // The whole point of the representation: `job.data` carries these and a Data Request row has
    // no owner to scope a leak to, so they must not survive the mapping (docs/adr/0037).
    it('never returns the submitter, their privilege, or the queue', async () => {
      const filterId = await createFilter([polygon]);
      const token = getUserToken('dr-submitter-id', 'dr-submitter@example.com');
      const res = await submit(await descriptive(filterId))
        .set('Authorization', `Bearer ${token}`)
        .expect(201);

      const serialised = JSON.stringify(res.body);
      expect(serialised).not.toContain('created_by');
      expect(serialised).not.toContain('isDataAdmin');
      expect(serialised).not.toContain('isSuperAdmin');
      expect(serialised).not.toContain('dr-submitter@example.com');
      expect(res.body.queue).toBeUndefined();
    });

    it('rejects a request carrying a job type', async () => {
      const filterId = await createFilter([polygon]);
      // `type` was the /jobs discriminator and has no meaning here; the schema forbids extra
      // properties rather than silently ignoring one that used to select a queue.
      const res = await submit({ type: JobQueues.DATA_REQUESTS, statistics_type: StatisticsType.DESCRIPTIVE, filter_id: filterId });
      expect(res.statusCode).toBe(400);
    });

    it('rejects an unknown filter with 404', async () => {
      const res = await submit(await descriptive('960ee487-a6bd-4da8-8ef0-da6ef23d0e80'));
      expect(res.statusCode).toBe(404);
    });

    it('rejects a filter with no geometries when no file_id is given', async () => {
      const filterId = await createFilter([]);
      const res = await submit(await descriptive(filterId));
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain('no geometries');
    });

    it('rejects label_field without file_id', async () => {
      const filterId = await createFilter([polygon]);
      const res = await submit(await descriptive(filterId, { label_field: 'field_name' }));
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain('label_field requires file_id');
    });

    it('checks unit_raster_filter_id', async () => {
      await addLabelledRasterFilter('dr_unit_rf_on', true);
      await addLabelledRasterFilter('dr_unit_rf_off', false);
      const filterId = await createFilter([polygon]);
      const withRasterFilter = async (extra: object) => submit(await descriptive(filterId, extra));

      for (const extra of [{ file_id: 'some-file' }, { label_field: 'name' }]) {
        const res = await withRasterFilter({ unit_raster_filter_id: 'dr_unit_rf_on', ...extra });
        expect(res.statusCode).toBe(400);
        expect(res.body.detail).toContain('cannot be combined with file_id or label_field');
      }
      expect((await withRasterFilter({ unit_raster_filter_id: 'dr_unit_rf_unknown' })).statusCode).toBe(404);

      const inactive = await withRasterFilter({ unit_raster_filter_id: 'dr_unit_rf_off' });
      expect(inactive.statusCode).toBe(404);
      expect(inactive.body.detail).toContain('not found');

      const usable = await withRasterFilter({ unit_raster_filter_id: 'dr_unit_rf_on' });
      expect(usable.statusCode).toBe(201);
      expect(usable.body.request.unit_raster_filter_id).toBe('dr_unit_rf_on');
    });

    // Its units and labels would publish the Dataset's data (docs/adr/0072)
    it('answers a file mapped to a Dataset as not found', async () => {
      const filterId = await createFilter([polygon]);
      const file = await addFile('dr-mapped.geojson');
      const body = await descriptive(filterId, { file_id: file.slug, label_field: 'field_name' });

      // Unmapped, the same file gets past the lookup and fails on its missing metadata
      const unmapped = await submit(body);
      expect(unmapped.statusCode).toBe(400);
      expect(unmapped.body.detail).toContain('has no vector metadata');

      await linkMapping(file, {});
      const mapped = await submit(body);
      expect(mapped.statusCode).toBe(404);
      expect(mapped.body.detail).toBe(`Resource '${file.slug}' not found`);
    });

    it('rejects a named dataset the caller cannot preview with 403', async () => {
      const dataset = await addDataset('private-dr-ds', [0, 0, 2, 2], GISDataType.POINT);
      const entityManager = await getEntityManager();
      await entityManager.query(`UPDATE datasets SET visibility = 'private' WHERE id = $1`, [dataset.id]);

      const filterId = await createFilter([polygon]);
      const res = await submit(await descriptive(filterId, { dataset_ids: [dataset.slug] }));
      expect(res.statusCode).toBe(403);
    });

    // The test above is the same Dataset, Published
    it('accepts a named private dataset that is not Published, as it would an unknown one (docs/adr/0057)', async () => {
      const dataset = await addDataset('unpublished-dr-ds', [0, 0, 2, 2], GISDataType.POINT);
      const entityManager = await getEntityManager();
      await entityManager.query(`UPDATE datasets SET visibility = 'private', status = 'LOADED' WHERE id = $1`, [dataset.id]);

      const filterId = await createFilter([polygon]);
      const res = await submit(await descriptive(filterId, { dataset_ids: [dataset.slug] }));
      expect(res.statusCode).toBe(201);
    });

    it('rejects a missing statistics_type', async () => {
      const filterId = await createFilter([polygon]);
      const res = await submit({ filter_id: filterId });
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.body)).toContain('statistics_type');
    });

    it('rejects an unknown statistics_type', async () => {
      const filterId = await createFilter([polygon]);
      const res = await submit({ filter_id: filterId, statistics_type: 'not-a-type' });
      expect(res.statusCode).toBe(400);
    });

    // crea-index left this queue for soil-indexes (ADR 0036), so its old name is now simply an
    // unknown Statistics Type rather than a special case.
    it('rejects statistics_type crea-index, which is no longer a Statistics Type', async () => {
      const filterId = await createFilter([polygon]);
      const res = await submit({ filter_id: filterId, statistics_type: 'crea-index' });
      expect(res.statusCode).toBe(400);
    });

    it('rejects histogram_bins, which no type takes any more', async () => {
      const filterId = await createFilter([polygon]);
      const res = await submit(await descriptive(filterId, { histogram_bins: 10 }));
      expect(res.statusCode).toBe(400);
    });

    it('rejects a request with no variable or no time_aggregation', async () => {
      const filterId = await createFilter([polygon]);
      const noVariable = await submit({ statistics_type: StatisticsType.DESCRIPTIVE, filter_id: filterId, time_aggregation: 1 });
      expect(noVariable.statusCode).toBe(400);
      expect(JSON.stringify(noVariable.body)).toContain('variable');

      const { time_aggregation: _omitted, ...withoutTime } = await descriptive(filterId);
      const noTime = await submit(withoutTime);
      expect(noTime.statusCode).toBe(400);
      expect(JSON.stringify(noTime.body)).toContain('time_aggregation');
    });
  });

  describe('POST /data-requests — class-distribution', () => {
    const PH_CLASSES = [
      { name: 'Acid', max: 6.5 },
      { name: 'Neutral', min: 6.5, max: 7.5 },
      { name: 'Alkaline', min: 7.5 },
    ];

    let propertyCounter = 0;
    const addProperty = async () => {
      const category = await addCategory(`cd-route-cat-${propertyCounter}`);
      return addSoilProperty(`cd-route-ph-${propertyCounter++}`, category.id, 'pH');
    };

    const submitClassDistribution = async (overrides: Record<string, unknown> = {}, filterParameters: object = {}) => {
      const property = await addProperty();
      const filterId = await createFilter([polygon], filterParameters);
      return submit({
        statistics_type: StatisticsType.CLASS_DISTRIBUTION,
        filter_id: filterId,
        variable: { type: 'soil-property', id: property.slug },
        classes: PH_CLASSES,
        value_type: 'percentage',
        time_aggregation: 1,
        ...overrides,
      });
    };

    it('accepts a valid request and echoes every parameter back', async () => {
      const res = await submitClassDistribution({ time_aggregation: 3, depth_ranges: 'standard' });

      expect(res.statusCode).toBe(201);
      expect(res.body.request.statistics_type).toBe(StatisticsType.CLASS_DISTRIBUTION);
      expect(res.body.request.variable.type).toBe('soil-property');
      expect(res.body.request.classes).toEqual(PH_CLASSES);
      expect(res.body.request.time_aggregation).toBe(3);
      expect(res.body.request.depth_ranges).toBe('standard');
      expect(res.body.request.value_type).toBe('percentage');
    });

    it('accepts a property the filter admits', async () => {
      const property = await addProperty();
      const filterId = await createFilter([polygon], { soil_properties: [property.slug] });
      const res = await submit({
        statistics_type: StatisticsType.CLASS_DISTRIBUTION,
        filter_id: filterId,
        variable: { type: 'soil-property', id: property.slug },
        classes: PH_CLASSES,
        value_type: 'count',
        time_aggregation: 1,
      });
      expect(res.statusCode).toBe(201);
    });

    it('rejects a property the filter excludes', async () => {
      const other = await addProperty();
      const res = await submitClassDistribution({}, { soil_properties: [other.slug] });
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain('is excluded by filter');
    });

    it('accepts generated classes in place of classes, and echoes them back as submitted', async () => {
      const res = await submitClassDistribution({ classes: undefined, class_count: 8, class_method: 'equal-interval' });
      expect(res.statusCode).toBe(201);
      expect(res.body.request.class_count).toBe(8);
      expect(res.body.request.class_method).toBe('equal-interval');
      expect(res.body.request).not.toHaveProperty('classes');
    });

    it.each([
      ['both classes and class_count', { class_count: 5, class_method: 'quantile' }, 'not both'],
      ['class_count without class_method', { classes: undefined, class_count: 5 }, 'class_count requires class_method'],
      ['class_method without class_count', { classes: undefined, class_method: 'quantile' }, 'class_method requires class_count'],
    ])('rejects %s', async (_label, overrides, detail) => {
      const res = await submitClassDistribution(overrides);
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain(detail);
    });

    it('rejects a class_count outside 3-20 and an unknown class_method', async () => {
      expect((await submitClassDistribution({ classes: undefined, class_count: 2, class_method: 'quantile' })).statusCode).toBe(400);
      expect((await submitClassDistribution({ classes: undefined, class_count: 21, class_method: 'quantile' })).statusCode).toBe(400);
      expect((await submitClassDistribution({ classes: undefined, class_count: 5, class_method: 'jenks' })).statusCode).toBe(400);
    });

    it('rejects a missing variable or missing classes', async () => {
      expect(JSON.stringify((await submitClassDistribution({ variable: undefined })).body)).toContain('variable');
      expect((await submitClassDistribution({ classes: undefined })).body.detail).toContain(
        'Parameter classes, or class_count with class_method, is required',
      );
    });

    it('rejects a missing or unknown value_type', async () => {
      const missing = await submitClassDistribution({ value_type: undefined });
      expect(missing.statusCode).toBe(400);
      expect(missing.body.detail).toContain('value_type is required');
      expect((await submitClassDistribution({ value_type: 'ratio' })).statusCode).toBe(400);
    });

    it('rejects a variable that is not a soil property', async () => {
      expect((await submitClassDistribution({ variable: { type: 'soil-index', id: 'crea-index' } })).statusCode).toBe(400);
      const unknown = await submitClassDistribution({ variable: { type: 'soil-property', id: 'no-such-property' } });
      expect(unknown.statusCode).toBe(400);
      expect(unknown.body.detail).toContain('is not a soil property');
    });

    it.each([
      [
        'overlapping classes',
        [
          { name: 'A', min: 0, max: 5 },
          { name: 'B', min: 4, max: 9 },
        ],
        'overlap',
      ],
      [
        'two classes open below',
        [
          { name: 'A', max: 5 },
          { name: 'B', max: 9 },
        ],
        'overlap',
      ],
      ['a class with no bound', [{ name: 'A' }], 'needs a min, a max, or both'],
      ['min not below max', [{ name: 'A', min: 5, max: 5 }], 'needs min below max'],
      [
        'a duplicate name',
        [
          { name: 'A', max: 5 },
          { name: 'A', min: 5 },
        ],
        'used more than once',
      ],
      ['the reserved name', [{ name: 'unclassified', min: 0 }], 'reserved'],
    ])('rejects %s', async (_label, classes, detail) => {
      const res = await submitClassDistribution({ classes });
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain(detail);
    });

    it('accepts classes that touch without overlapping, in any order', async () => {
      const res = await submitClassDistribution({
        classes: [
          { name: 'High', min: 7.5 },
          { name: 'Low', max: 6.5 },
          { name: 'Mid', min: 6.5, max: 7.5 },
        ],
      });
      expect(res.statusCode).toBe(201);
    });

    it('rejects more than 20 classes and a time_aggregation outside 1-10', async () => {
      const many = Array.from({ length: 21 }, (_, i) => ({ name: `C${i}`, min: i, max: i + 1 }));
      expect((await submitClassDistribution({ classes: many })).statusCode).toBe(400);
      expect((await submitClassDistribution({ time_aggregation: 0 })).statusCode).toBe(400);
      expect((await submitClassDistribution({ time_aggregation: 11 })).statusCode).toBe(400);
      expect((await submitClassDistribution({ depth_ranges: 'harmonised' })).statusCode).toBe(400);
    });

    it('accepts time_aggregation none', async () => {
      expect((await submitClassDistribution({ time_aggregation: 'none' })).statusCode).toBe(201);
    });

    it('rejects class-distribution parameters sent with descriptive', async () => {
      const filterId = await createFilter([polygon]);
      const res = await submit(await descriptive(filterId, { classes: [{ name: 'All', min: 0 }] }));
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain('classes does not apply');

      const withValueType = await submit(await descriptive(filterId, { value_type: 'count' }));
      expect(withValueType.statusCode).toBe(400);
      expect(withValueType.body.detail).toContain('value_type does not apply');

      const withClassCount = await submit(await descriptive(filterId, { class_count: 5 }));
      expect(withClassCount.statusCode).toBe(400);
      expect(withClassCount.body.detail).toContain('class_count does not apply');
    });
  });

  describe('POST /data-requests — value-range', () => {
    let propertyCounter = 0;
    const addProperty = async () => {
      const category = await addCategory(`vr-route-cat-${propertyCounter}`);
      return addSoilProperty(`vr-route-ph-${propertyCounter++}`, category.id, 'pH');
    };

    const submitValueRange = async (overrides: Record<string, unknown> = {}, filterParameters: object = {}) => {
      const property = await addProperty();
      const filterId = await createFilter([polygon], filterParameters);
      return submit({
        statistics_type: StatisticsType.VALUE_RANGE,
        filter_id: filterId,
        variable: { type: 'soil-property', id: property.slug },
        time_aggregation: 'none',
        ...overrides,
      });
    };

    it('accepts a variable alone and echoes it back', async () => {
      const res = await submitValueRange();
      expect(res.statusCode).toBe(201);
      expect(res.body.request.statistics_type).toBe(StatisticsType.VALUE_RANGE);
      expect(res.body.request.variable.type).toBe('soil-property');
    });

    it('rejects a missing variable, an unknown soil property, and one the filter excludes', async () => {
      const missing = await submitValueRange({ variable: undefined });
      expect(missing.statusCode).toBe(400);
      expect(JSON.stringify(missing.body)).toContain('variable');

      const unknown = await submitValueRange({ variable: { type: 'soil-property', id: 'no-such-property' } });
      expect(unknown.statusCode).toBe(400);
      expect(unknown.body.detail).toContain('is not a soil property');

      const other = await addProperty();
      const excluded = await submitValueRange({}, { soil_properties: [other.slug] });
      expect(excluded.statusCode).toBe(400);
      expect(excluded.body.detail).toContain('is excluded by filter');
    });

    it.each([
      ['classes', { classes: [{ name: 'All', min: 0 }] }],
      ['class_count', { class_count: 5, class_method: 'quantile' }],
      ['value_type', { value_type: 'count' }],
      ['depth_ranges', { depth_ranges: 'standard' }],
    ])('rejects %s, which value-range does not use', async (name, overrides) => {
      const res = await submitValueRange(overrides);
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain(`${name} does not apply to statistics_type 'value-range'`);
    });
  });

  describe('POST /data-requests — correlation', () => {
    let propertyCounter = 0;
    const addProperty = async () => {
      const category = await addCategory(`cr-route-cat-${propertyCounter}`);
      return addSoilProperty(`cr-route-prop-${propertyCounter++}`, category.id, '%');
    };

    const submitCorrelation = async (overrides: Record<string, unknown> = {}, filterParameters: object = {}) => {
      const x = await addProperty();
      const y = await addProperty();
      const filterId = await createFilter([polygon], filterParameters);
      return submit({
        statistics_type: StatisticsType.CORRELATION,
        filter_id: filterId,
        variable_x: { type: 'soil-property', id: x.slug },
        variable_y: { type: 'soil-property', id: y.slug },
        measure: 'median',
        depth_ranges: 'standard',
        time_aggregation: 3,
        ...overrides,
      });
    };

    it('accepts a valid request and echoes both axes and the measure back', async () => {
      const res = await submitCorrelation();
      expect(res.statusCode).toBe(201);
      expect(res.body.request.statistics_type).toBe(StatisticsType.CORRELATION);
      expect(res.body.request.variable_x.type).toBe('soil-property');
      expect(res.body.request.variable_y.type).toBe('soil-property');
      expect(res.body.request.measure).toBe('median');
      expect(res.body.request.depth_ranges).toBe('standard');

      const read = await request(app).get(`/data-requests/${res.body.id}`).expect(200);
      expect(read.body.request).toMatchObject({ variable_x: res.body.request.variable_x, measure: 'median' });
    });

    it('rejects the same soil property on both axes', async () => {
      const property = await addProperty();
      const variable = { type: 'soil-property', id: property.slug };
      const res = await submitCorrelation({ variable_x: variable, variable_y: variable });
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain('must name different soil properties');
    });

    it.each([
      ['a soil-index variable', { variable_y: { type: 'soil-index', id: uuidv4() } }, 'soil indexes are not supported for correlation'],
      ['depth_ranges none', { depth_ranges: 'none' }, "depth_ranges must be 'standard'"],
      ['no measure', { measure: undefined }, 'measure is required'],
      ['an unknown measure', { measure: 'mode' }, 'measure'],
      ['variable', { variable: { type: 'soil-property', id: 'ph' } }, "variable does not apply to statistics_type 'correlation'"],
      ['classes', { classes: [{ name: 'All', min: 0 }] }, "classes does not apply to statistics_type 'correlation'"],
      [
        'an unknown soil property',
        { variable_x: { type: 'soil-property', id: 'no-such-property' } },
        "variable_x.id 'no-such-property' is not a soil property",
      ],
    ])('rejects %s', async (_name, overrides, reason) => {
      const res = await submitCorrelation(overrides);
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.body)).toContain(reason);
    });

    it('rejects a soil property the filter excludes', async () => {
      const other = await addProperty();
      const res = await submitCorrelation({}, { soil_properties: [other.slug] });
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain('is excluded by filter');
    });

    it('rejects an old slug and the current slug of one soil property', async () => {
      const property = await addProperty();
      const oldSlug = property.slug;
      const entityManager = await getEntityManager();
      await entityManager.query(`UPDATE soil_properties SET property_name = $1 WHERE id = $2`, [
        `${property.property_name}-renamed`,
        property.id,
      ]);
      const [{ slug: currentSlug }] = await entityManager.query(`SELECT slug FROM soil_properties WHERE id = $1`, [property.id]);
      expect(currentSlug).not.toBe(oldSlug);

      const res = await submitCorrelation({
        variable_x: { type: 'soil-property', id: oldSlug },
        variable_y: { type: 'soil-property', id: currentSlug },
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain('must name different soil properties');
    });
  });

  describe('POST /data-requests — soil-index variables', () => {
    const writeRun = async (): Promise<string> => {
      const run = uuidv4();
      await writeSoilIndexRun(await getEntityManager(), run, SoilIndexType.CREA_INDEX, [
        { type: 'Feature', id: uuidv4(), geometry: { type: 'Point', coordinates: [1, 1] }, properties: { value: 0.5 } },
      ]);
      return run;
    };

    const submitOverRun = async (run: string, overrides: Record<string, unknown> = {}, filterParameters: object = {}) => {
      const filterId = await createFilter([polygon], filterParameters);
      return submit({
        statistics_type: StatisticsType.VALUE_RANGE,
        filter_id: filterId,
        variable: { type: 'soil-index', id: run },
        time_aggregation: 'none',
        ...overrides,
      });
    };

    it('accepts a completed soil index run for value-range and class-distribution', async () => {
      const run = await writeRun();
      expect((await submitOverRun(run)).statusCode).toBe(201);
      const distribution = await submitOverRun(run, {
        statistics_type: StatisticsType.CLASS_DISTRIBUTION,
        class_count: 4,
        class_method: 'equal-interval',
        value_type: 'count',
      });
      expect(distribution.statusCode).toBe(201);
    });

    it('rejects an id that is not a completed soil index run', async () => {
      const res = await submitOverRun(uuidv4());
      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain('is not a completed soil index run');
    });

    it('accepts a filter with criteria: the sampling dates apply to scores and the rest are ignored', async () => {
      const res = await submitOverRun(await writeRun(), {}, { min_depth: 0, max_depth: 30, min_sampling_date: '2015' });
      expect(res.statusCode).toBe(201);
    });

    it('rejects dataset_ids and depth_ranges, which scores have no use for', async () => {
      const run = await writeRun();
      const withDatasets = await submitOverRun(run, { dataset_ids: ['any'] });
      expect(withDatasets.statusCode).toBe(400);
      expect(withDatasets.body.detail).toContain('dataset_ids does not apply to a soil-index variable');

      const withDepths = await submitOverRun(run, {
        statistics_type: StatisticsType.CLASS_DISTRIBUTION,
        class_count: 4,
        class_method: 'quantile',
        value_type: 'count',
        depth_ranges: 'standard',
      });
      expect(withDepths.statusCode).toBe(400);
      expect(withDepths.body.detail).toContain('depth_ranges does not apply to a soil-index variable');
    });
  });

  describe('GET /data-requests/{id}', () => {
    it('is readable without a token by anyone holding the id', async () => {
      const filterId = await createFilter([polygon]);
      const token = getUserToken('dr-owner-id', 'dr-owner@example.com');
      const created = await submit(await descriptive(filterId))
        .set('Authorization', `Bearer ${token}`)
        .expect(201);

      // No token at all, and a request submitted under someone else's: the id is the permission.
      const res = await request(app).get(`/data-requests/${created.body.id}`).expect(200);
      expect(res.body.id).toBe(created.body.id);
      expect(res.body.request.filter_id).toBe(filterId);
    });

    it('is readable by a bearer other than the submitter', async () => {
      const filterId = await createFilter([polygon]);
      const submitter = getUserToken('dr-a-id', 'dr-a@example.com');
      const stranger = getUserToken('dr-b-id', 'dr-b@example.com');
      const created = await submit(await descriptive(filterId))
        .set('Authorization', `Bearer ${submitter}`)
        .expect(201);

      await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${stranger}`).expect(200);
    });

    it('returns 404 for an unknown id', async () => {
      await request(app).get('/data-requests/960ee487-a6bd-4da8-8ef0-da6ef23d0e80').expect(404);
    });
  });

  // One door: the same id must not be reachable through /jobs, where the rules contradict these
  // (ownership on read, cancel-without-destroy on delete) — docs/adr/0037.
  describe('the /jobs door is closed for this queue', () => {
    it('does not serve a data request through GET or DELETE /jobs/{jobId}', async () => {
      const filterId = await createFilter([polygon]);
      const token = getUserToken('dr-jobs-door-id', 'dr-jobs-door@example.com');
      const created = await submit(await descriptive(filterId))
        .set('Authorization', `Bearer ${token}`)
        .expect(201);

      // 404 and not 403: through that door the resource does not exist. Asserted with the
      // submitter's own token, so this is the queue rule and not the ownership one.
      await request(app).get(`/jobs/${created.body.id}`).set('Authorization', `Bearer ${token}`).expect(404);
      await request(app).delete(`/jobs/${created.body.id}`).set('Authorization', `Bearer ${token}`).expect(404);

      // And the request itself is untouched by the refused delete.
      await request(app).get(`/data-requests/${created.body.id}`).expect(200);
    });

    it('does not list a data request in GET /jobs, even to its submitter', async () => {
      jest.spyOn(BulkLoaderModule, 'processBulkLoad').mockResolvedValue(undefined);
      const filterId = await createFilter([polygon]);
      const token = await getDataAdminToken();
      const created = await submit(await descriptive(filterId))
        .set('Authorization', `Bearer ${token}`)
        .expect(201);

      // A job on a served queue from the same caller, so an empty list cannot pass for a filter
      // that dropped everything.
      await addUnpublishedDataset('dr-jobs-list-dataset', [0, 0, 1, 1]);
      const bulk = await request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${token}`)
        .send({ type: JobQueues.BULK_LOAD, dataset_id: 'dr-jobs-list-dataset' })
        .expect(201);

      const res = await request(app).get('/jobs').set('Authorization', `Bearer ${token}`).expect(200);
      const ids = res.body.map((job: { id: string }) => job.id);
      expect(ids).toContain(bulk.body.id);
      expect(ids).not.toContain(created.body.id);
      expect(res.body.some((job: { queue: string }) => job.queue === JobQueues.DATA_REQUESTS)).toBe(false);
    });
  });

  describe('DELETE /data-requests/{id}', () => {
    it('destroys a request without a token and makes it unreadable', async () => {
      const filterId = await createFilter([polygon]);
      const created = await submit(await descriptive(filterId)).expect(201);

      await request(app).delete(`/data-requests/${created.body.id}`).expect(204);
      // Not "cancelled": the job survives in that state until retention, and reporting it would
      // keep answering for a resource the caller destroyed.
      await request(app).get(`/data-requests/${created.body.id}`).expect(404);
    });

    it('lets any bearer destroy it, including one who did not submit it', async () => {
      const filterId = await createFilter([polygon]);
      const submitter = getUserToken('dr-del-a-id', 'dr-del-a@example.com');
      const stranger = getUserToken('dr-del-b-id', 'dr-del-b@example.com');
      const created = await submit(await descriptive(filterId))
        .set('Authorization', `Bearer ${submitter}`)
        .expect(201);

      await request(app).delete(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${stranger}`).expect(204);
      await request(app).get(`/data-requests/${created.body.id}`).expect(404);
    });

    it('returns 404 when there is neither a run nor a record', async () => {
      await request(app).delete('/data-requests/960ee487-a6bd-4da8-8ef0-da6ef23d0e80').expect(404);
    });

    it('returns 404 on a second delete', async () => {
      const filterId = await createFilter([polygon]);
      const created = await submit(await descriptive(filterId)).expect(201);

      await request(app).delete(`/data-requests/${created.body.id}`).expect(204);
      await request(app).delete(`/data-requests/${created.body.id}`).expect(404);
    });

    /**
     * The case the tests above cannot reach, and the one where DELETE is easiest to get wrong.
     * Every other test here destroys a Run that is still cancellable; pg-boss's `cancel` only
     * updates jobs below `completed`, so on a Run that already finished it matches nothing and the
     * job goes on answering for a request the caller destroyed. `finishRun` drives it there.
     */
    it('destroys a request whose run already completed', async () => {
      const filterId = await createFilter([polygon]);
      const created = await submit(await descriptive(filterId)).expect(201);
      await finishRun(created.body.id);

      // Readable first, so the 404 below is this DELETE's doing and not a request that was never there.
      await request(app).get(`/data-requests/${created.body.id}`).expect(200);

      await request(app).delete(`/data-requests/${created.body.id}`).expect(204);
      await request(app).get(`/data-requests/${created.body.id}`).expect(404);
      await request(app).delete(`/data-requests/${created.body.id}`).expect(404);
    });

    it('leaves no job behind for a completed run it destroyed', async () => {
      const filterId = await createFilter([polygon]);
      const created = await submit(await descriptive(filterId)).expect(201);
      await finishRun(created.body.id);

      await request(app).delete(`/data-requests/${created.body.id}`).expect(204);

      // Not merely hidden: a terminated job cannot be cancelled, so the row itself is removed.
      // Left standing, it would also be the one thing that could resurrect the record.
      const entityManager = await getEntityManager();
      const rows = await entityManager.query(`SELECT state FROM ${PG_BOSS_SCHEMA}.job WHERE id = $1`, [created.body.id]);
      expect(rows).toHaveLength(0);
    });
  });

  // docs/adr/0041: an attached request is gated by its config item, not by its id alone.
  describe('attached to a config item', () => {
    const authorEmail = 'dr-author@example.com';
    const readerEmail = 'dr-reader@example.com';
    const author = () => getUserToken('dr-author-id', authorEmail);
    const reader = () => getUserToken('dr-reader-id', readerEmail);
    const stranger = () => getUserToken('dr-stranger-id', 'dr-stranger@example.com');

    /** A fresh plugin config item: the author claims write, the reader is granted read. */
    const claimConfig = async (data: object = { widgets: [] }, configId = `plugin:dashboards:dashboards:${uuidv4()}`): Promise<string> => {
      await request(app).put(`/configs/${configId}`).set('Authorization', `Bearer ${author()}`).send(data).expect(200);
      await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${author()}`)
        .send({ [authorEmail]: ['write'], [readerEmail]: ['read'] })
        .expect(200);
      return configId;
    };

    const leave = (configId: string, token: string) => request(app).delete(`/configs/${configId}`).set('Authorization', `Bearer ${token}`);

    /** Deletes an item from claimConfig: the reader leaves, then the author, its last holder (docs/adr/0083). */
    const deleteConfig = async (configId: string) => {
      await leave(configId, reader()).expect(204);
      await leave(configId, author()).expect(204);
    };

    const submitAttached = async (configId: string, token: string = author()) => {
      const filterId = await createFilter([polygon]);
      return submit(await descriptive(filterId, { config_id: configId })).set('Authorization', `Bearer ${token}`);
    };

    /** Submits as the author and asserts it was accepted. */
    const createAttached = async (configId: string) => {
      const res = await submitAttached(configId);
      expect(res.statusCode).toBe(201);
      return res;
    };

    describe('POST', () => {
      it('records the config item in the request', async () => {
        const configId = await claimConfig();
        const res = await submitAttached(configId);
        expect(res.statusCode).toBe(201);
        expect(res.body.request.config_id).toBe(configId);
      });

      it('rejects a config id outside the plugin namespace', async () => {
        const filterId = await createFilter([polygon]);
        const res = await submit(await descriptive(filterId, { config_id: 'theme' })).set('Authorization', `Bearer ${author()}`);
        expect(res.statusCode).toBe(400);
        expect(res.body.detail).toContain('is not a plugin config id');
      });

      it('rejects a config item that was never saved', async () => {
        const res = await submitAttached(`plugin:dashboards:dashboards:${uuidv4()}`);
        expect(res.statusCode).toBe(404);
      });

      it('rejects a caller holding only read on the config item', async () => {
        const res = await submitAttached(await claimConfig(), reader());
        expect(res.statusCode).toBe(403);
      });

      // Existence is checked before write, so this is a 404 although the delete also dropped the
      // author's grant; it is also what stops a Privileged caller, who needs no grant.
      it('rejects a soft-deleted config item', async () => {
        const configId = await claimConfig();
        await deleteConfig(configId);

        const res = await submitAttached(configId);
        expect(res.statusCode).toBe(404);
      });
    });

    describe('GET', () => {
      it('is readable with read or write on the config item', async () => {
        const created = await createAttached(await claimConfig());

        await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${author()}`).expect(200);
        await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${reader()}`).expect(200);
      });

      it('is forbidden without read on the config item, token or not', async () => {
        const created = await createAttached(await claimConfig());

        await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${stranger()}`).expect(403);
        await request(app).get(`/data-requests/${created.body.id}`).expect(403);
      });

      it("counts everyone's read, so a public dashboard is readable without a token", async () => {
        const configId = await claimConfig();
        await request(app)
          .put(`/configs/${configId}/entitlements`)
          .set('Authorization', `Bearer ${author()}`)
          .send({ [authorEmail]: ['write'], everyone: ['read'] })
          .expect(200);
        const created = await createAttached(configId);

        await request(app).get(`/data-requests/${created.body.id}`).expect(200);
        await request(app).delete(`/data-requests/${created.body.id}`).expect(403);
      });

      // ADR-0079: the route loads no entitlements, so the check loads the caller's own.
      describe('of a dashboard listing a private Dataset', () => {
        let privateSlug: string;
        let publicSlug: string;
        beforeEach(async () => {
          const privateDataset = await addDataset('dr-dashboard-private', [0, 0, 2, 2], GISDataType.POINT);
          // Taking Access Requests, so the 403 lists it (ADR-0079)
          const takesAccessRequests = `UPDATE datasets SET visibility = 'private', allow_access_requests = true WHERE id = $1`;
          await (await getEntityManager()).query(takesAccessRequests, [privateDataset.id]);
          privateSlug = privateDataset.slug;
          publicSlug = (await addDataset('dr-dashboard-public', [0, 0, 2, 2], GISDataType.POINT)).slug;
        });

        it('is forbidden without preview on that Dataset, and readable with it', async () => {
          const created = await createAttached(await claimConfig({ widgets: [], datasets: [privateSlug, publicSlug] }));

          const res = await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${reader()}`).expect(403);
          expect(res.body).toMatchObject({ status: 403, datasets: [privateSlug], has_unavailable_datasets: false });

          await request(app)
            .put(`/datasets/${privateSlug}/entitlements`)
            .set('Authorization', `Bearer ${await getSuperAdminToken()}`)
            .send({ [readerEmail]: ['preview'] })
            .expect(200);
          await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${reader()}`).expect(200);
        });

        it('stays forbidden after a writer without preview tries to save the dashboard without that Dataset', async () => {
          const configId = await claimConfig({ widgets: [], datasets: [privateSlug] });
          const created = await createAttached(configId);

          const put = await request(app)
            .put(`/configs/${configId}`)
            .set('Authorization', `Bearer ${author()}`)
            .send({ widgets: [], datasets: [] })
            .expect(403);
          expect(put.body).toMatchObject({ status: 403, datasets: [privateSlug], has_unavailable_datasets: false });
          await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${reader()}`).expect(403);
        });

        it('leaves the write check alone: write destroys the request without preview', async () => {
          const created = await createAttached(await claimConfig({ widgets: [], datasets: [privateSlug] }));

          await request(app).delete(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${author()}`).expect(204);
        });

        it('does not check a config item that is not a dashboard', async () => {
          const configId = await claimConfig({ datasets: [privateSlug] }, `plugin:dashboards:widgets:${uuidv4()}`);
          const created = await createAttached(configId);

          await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${reader()}`).expect(200);
        });
      });

      it('is gated after the run completed too', async () => {
        const configId = await claimConfig();
        const created = await createAttached(configId);
        await finishRun(created.body.id, configId);

        await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${reader()}`).expect(200);
        await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${stranger()}`).expect(403);
      });
    });

    describe('DELETE', () => {
      it('is forbidden with only read on the config item, and leaves the request standing', async () => {
        const created = await createAttached(await claimConfig());

        await request(app).delete(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${reader()}`).expect(403);
        await request(app).delete(`/data-requests/${created.body.id}`).expect(403);
        await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${reader()}`).expect(200);
      });

      it('destroys the request with write on the config item', async () => {
        const created = await createAttached(await claimConfig());

        await request(app).delete(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${author()}`).expect(204);
        await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${author()}`).expect(404);
      });
    });

    describe('DELETE /configs/{configId}', () => {
      it('destroys every request attached to the item, running or completed, and nothing else', async () => {
        const configId = await claimConfig();
        const running = await createAttached(configId);
        const completed = await createAttached(configId);
        await finishRun(completed.body.id, configId);
        const unattached = await submit(await descriptive(await createFilter([polygon]))).expect(201);

        await deleteConfig(configId);

        await request(app).get(`/data-requests/${running.body.id}`).set('Authorization', `Bearer ${author()}`).expect(404);
        await request(app).get(`/data-requests/${completed.body.id}`).set('Authorization', `Bearer ${author()}`).expect(404);
        await request(app).get(`/data-requests/${unattached.body.id}`).expect(200);

        const entityManager = await getEntityManager();
        const records = await entityManager.query(`SELECT id FROM data_requests WHERE id = $1`, [completed.body.id]);
        expect(records).toHaveLength(0);
        const jobs = await entityManager.query(`SELECT id, state FROM ${PG_BOSS_SCHEMA}.job WHERE id = ANY($1::uuid[])`, [
          [running.body.id, completed.body.id],
        ]);
        expect(jobs).toEqual([{ id: running.body.id, state: 'cancelled' }]);
      });

      // EVERYONE's read doesn't keep the item once its last holder leaves
      it('destroys every grant on the item, EVERYONE included, and none on other items', async () => {
        const configId = await claimConfig();
        const otherId = await claimConfig();
        await request(app)
          .put(`/configs/${configId}/entitlements`)
          .set('Authorization', `Bearer ${author()}`)
          .send({ [authorEmail]: ['write'], [EVERYONE]: ['read'] })
          .expect(200);

        await leave(configId, author()).expect(204);

        const entityManager = await getEntityManager();
        const rows: { id: string; configs: unknown }[] = await entityManager.query(
          `SELECT id, data->'configs' AS configs FROM entitlements`,
        );
        expect(Object.fromEntries(rows.map(({ id, configs }) => [id, configs]))).toEqual({
          [authorEmail]: { [otherId]: ['write'] },
          [readerEmail]: { [otherId]: ['read'] },
          [EVERYONE]: {},
        });
      });

      it('is final: the former author can neither save nor delete the item again', async () => {
        const configId = await claimConfig();
        await deleteConfig(configId);

        await request(app).put(`/configs/${configId}`).set('Authorization', `Bearer ${author()}`).send({ widgets: [] }).expect(403);
        await leave(configId, author()).expect(403);
      });

      it('takes the item out of pending Invites, withdrawing one left granting nothing (docs/adr/0082)', async () => {
        const configId = await claimConfig();
        const otherId = await claimConfig();
        const invite = async (configs: object) =>
          (await request(app).post('/invites').set('Authorization', `Bearer ${author()}`).send({ grants: { configs } }).expect(201)).body;
        const only = await invite({ [configId]: ['read'] });
        const both = await invite({ [configId]: ['read'], [otherId]: ['read'] });

        await deleteConfig(configId);

        const redeem = (token: string) => request(app).post('/invites/redeem').set('Authorization', `Bearer ${stranger()}`).send({ token });
        await redeem(only.token).expect(404);
        const redeemed = await redeem(both.token).expect(200);
        expect(redeemed.body.grants).toEqual({ configs: { [otherId]: ['read'] } });
      });

      it('is a Delete for a Privileged caller, whoever still holds the item', async () => {
        const configId = await claimConfig();
        const created = await createAttached(configId);

        await leave(configId, await getSuperAdminToken()).expect(204);

        await request(app).get(`/configs/${configId}`).set('Authorization', `Bearer ${reader()}`).expect(404);
        await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${author()}`).expect(404);
      });

      // docs/adr/0083
      describe('by a caller who is not privileged', () => {
        const coWriterEmail = 'dr-cowriter@example.com';
        const coWriter = () => getUserToken('dr-cowriter-id', coWriterEmail);

        const configGrants = async (configId: string) =>
          (
            await request(app)
              .get(`/configs/${configId}/entitlements`)
              .set('Authorization', `Bearer ${await getSuperAdminToken()}`)
              .expect(200)
          ).body;

        it("is a Leave: the leaver's grant goes, and the item, its requests and the other grants stay", async () => {
          const configId = await claimConfig();
          const created = await createAttached(configId);

          await leave(configId, author()).expect(204);

          await request(app).get(`/configs/${configId}`).set('Authorization', `Bearer ${author()}`).expect(403);
          await request(app).get(`/configs/${configId}`).set('Authorization', `Bearer ${reader()}`).expect(200);
          await request(app).get(`/data-requests/${created.body.id}`).set('Authorization', `Bearer ${reader()}`).expect(200);
          expect(await configGrants(configId)).toEqual({ [readerEmail]: ['read'] });
        });

        it('lets a caller holding only read leave', async () => {
          const configId = await claimConfig();

          await leave(configId, reader()).expect(204);

          await request(app).get(`/configs/${configId}`).set('Authorization', `Bearer ${reader()}`).expect(403);
          expect(await configGrants(configId)).toEqual({ [authorEmail]: ['write'] });
        });

        it("refuses with 409 a caller who reaches the item only through EVERYONE's grant, and changes nothing", async () => {
          const configId = await claimConfig();
          await request(app)
            .put(`/configs/${configId}/entitlements`)
            .set('Authorization', `Bearer ${author()}`)
            .send({ [authorEmail]: ['write'], [EVERYONE]: ['write'] })
            .expect(200);

          const res = await leave(configId, stranger()).expect(409);

          expect(res.body).toMatchObject({ status: 409, shared_with_everyone: true });
          expect(await configGrants(configId)).toEqual({ [authorEmail]: ['write'], [EVERYONE]: ['write'] });
        });

        // A 204 would say it was removed while EVERYONE's grant keeps it in the caller's list
        it('refuses with 409 a holder of an item shared with everyone that others still hold, and changes nothing', async () => {
          const configId = await claimConfig();
          const grants = { [authorEmail]: ['write'], [readerEmail]: ['read'], [EVERYONE]: ['read'] };
          await request(app).put(`/configs/${configId}/entitlements`).set('Authorization', `Bearer ${author()}`).send(grants).expect(200);

          const res = await leave(configId, reader()).expect(409);

          expect(res.body).toMatchObject({ status: 409, shared_with_everyone: true });
          expect(await configGrants(configId)).toEqual(grants);
        });

        it('refuses with 403 a caller holding no grant when EVERYONE holds none', async () => {
          const configId = await claimConfig();

          await leave(configId, stranger()).expect(403);

          expect(await configGrants(configId)).toEqual({ [authorEmail]: ['write'], [readerEmail]: ['read'] });
        });

        it("takes the item out of the leaver's own pending Invites only", async () => {
          const configId = await claimConfig();
          const otherId = await claimConfig();
          await request(app)
            .put(`/configs/${configId}/entitlements`)
            .set('Authorization', `Bearer ${author()}`)
            .send({ [authorEmail]: ['write'], [coWriterEmail]: ['write'] })
            .expect(200);
          const invite = async (token: string, configs: object) =>
            (await request(app).post('/invites').set('Authorization', `Bearer ${token}`).send({ grants: { configs } }).expect(201)).body;
          const only = await invite(author(), { [configId]: ['read'] });
          const both = await invite(author(), { [configId]: ['read'], [otherId]: ['read'] });
          const coWriters = await invite(coWriter(), { [configId]: ['read'] });

          await leave(configId, author()).expect(204);

          const redeem = (token: string) =>
            request(app).post('/invites/redeem').set('Authorization', `Bearer ${stranger()}`).send({ token });
          await redeem(only.token).expect(404);
          expect((await redeem(both.token).expect(200)).body.grants).toEqual({ configs: { [otherId]: ['read'] } });
          expect((await redeem(coWriters.token).expect(200)).body.grants).toEqual({ configs: { [configId]: ['read'] } });
        });

        it('Deletes the item when its last two holders leave at once', async () => {
          const configId = await claimConfig();

          await Promise.all([leave(configId, author()).expect(204), leave(configId, reader()).expect(204)]);

          await request(app)
            .get(`/configs/${configId}`)
            .set('Authorization', `Bearer ${await getSuperAdminToken()}`)
            .expect(404);
        });
      });
    });
  });
});
