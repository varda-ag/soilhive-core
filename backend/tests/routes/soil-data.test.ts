import { describe, it, expect, jest } from '@jest/globals';
import request from 'supertest';
import { app } from '../../src/app';
import {
  addLicense,
  addRasterData,
  addSyntheticData,
  syntheticDataOptions,
  addSyntheticIngestionData,
  syntheticIngestionDataOptions,
  getLoadedDataCount,
} from '../../src/utils/mock';
import { getPolygonFromBbox } from '../../src/utils/geometry';
import { addRasterFilterData, addRasterFilterMappings, getDataAdminToken } from '../helper';
import { StatusCodes } from 'http-status-codes';
import * as RasterUtilsModule from '../../src/utils/raster';
import { GISDataType, IngestionStatus } from '../../src/types/data';
import * as computeRasterFootprints from '../../src/scripts/computeRasterFootprints';
import { getDataSource } from '../../src/utils/data-source';
import DatasetEntity from '../../src/entities/Dataset';

// addRasterData ingests through the real pipeline — at the production MIN_TILES=256 floor that's 60s+ per call even for
// these tiny fixtures.
(computeRasterFootprints as unknown as { MIN_TILES: number }).MIN_TILES = 16;

describe('Testing /soil-data routes', () => {
  it('Getting soil data without required parameter should fail', async () => {
    const res = await request(app).get(`/soil-data`);
    expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    expect(res.body.detail).toContain("must have required property 'datasets'");
  });

  it('Getting soil data where there is none should return empty results', async () => {
    const res = await request(app).get(`/soil-data`).query({ datasets: 'dataset1', limit: 100 });
    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body.length).toBe(0);
  });

  it('Validation of cursor parameter is working', async () => {
    const res = await request(app).get(`/soil-data`).query({ datasets: 'dataset1', limit: 100, cursor: 'invalid-cursor' });
    expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    expect(res.body.detail).toContain('Cursor decoding failure');
  });

  it('Validation of sort parameter is working', async () => {
    const res = await request(app).get(`/soil-data`).query({ datasets: 'dataset1', sort: 'wrong-field' });
    expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    expect(res.body.detail).toContain('sort must be equal to one of the allowed values');
  });

  it('Invalid filter UUID should trigger 400 error', async () => {
    const res = await request(app).get(`/soil-data`).query({ datasets: 'dataset1', filterId: 'invalid-filter-id' });
    expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    expect(res.body.detail).toContain('must match format "uuid"');
  });

  it('Unexistent filter id should trigger 404 error', async () => {
    const res = await request(app).get(`/soil-data`).query({ datasets: 'dataset1', filterId: '42f4c2bf-e678-42b8-8e7c-95fd110645a3' });
    expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
    expect(res.body.detail).toContain('not found');
  });

  // Fixed coordinates at land_cover=200 AND soil_groups=6777 within the test bbox
  const RASTER_POINT_COORDS = [[-80.8, -33.75]];
  const RASTER_POLYGON_COORDS = [
    [
      [
        [-80.81, -33.76],
        [-80.79, -33.76],
        [-80.79, -33.74],
        [-80.81, -33.74],
        [-80.81, -33.76],
      ],
    ],
  ];

  it.each([
    [GISDataType.POINT, {}, false, undefined],
    [GISDataType.POLYGONAL, {}, false, undefined],
    [GISDataType.POINT, { raster_filters: { land_cover: [200], soil_groups: [6777] } }, false, undefined],
    [GISDataType.POLYGONAL, { raster_filters: { land_cover: [200], soil_groups: [6777] } }, false, undefined],
    [GISDataType.POINT, { raster_filters: { land_cover: [200], soil_groups: [6777] } }, true, RASTER_POINT_COORDS],
    [GISDataType.POLYGONAL, { raster_filters: { land_cover: [200], soil_groups: [6777] } }, true, RASTER_POLYGON_COORDS],
  ])(
    'Should retrieve data when searching inside spatial extent',
    async (featureGeometryType, parameters, addRasterData, featureCoordinates) => {
      // Cases with raster data use the full raster tile bbox to guarantee feature coords are inside
      const bbox = [-80.82, -33.8, -80.76, -33.73];
      const featureCount = featureCoordinates?.length ?? 5;
      const { dataset } = await addSyntheticData({
        ...syntheticDataOptions,
        spatial_extent: bbox,
        id: 1001,
        soilPropertyNames: ['ph_test'],
        featureCount,
        featureGeometryType,
        featureCoordinates,
      });

      if (addRasterData) {
        await addRasterFilterData();
        await addRasterFilterMappings();
      }

      // Do not reference any overview (they don't exist in test dump)
      const mockSelectOverview = jest.spyOn(RasterUtilsModule, 'selectOverviewTable').mockImplementation((table: string) => {
        return table;
      });

      // Create a data filter with geometry inside the extent
      const filterId = await createFilter(bbox, parameters);

      // Call soil-data endpoint
      const soilDataRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100`);
      expect(soilDataRes.statusCode).toBe(StatusCodes.OK);
      expect(soilDataRes.body.length).toBeGreaterThan(0); // Should have data
      mockSelectOverview.mockRestore();
    },
  );

  it('Should return zero data when searching outside spatial extent', async () => {
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [0, 0, 10, 10],
      id: 1002,
      soilPropertyNames: ['oc_test'],
      featureCount: 5,
    });

    // Create a data filter with geometry outside the extent
    const filterId = await createFilter([20, 20, 30, 30]);

    // Call soil-data endpoint
    const soilDataRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100`);
    expect(soilDataRes.statusCode).toBe(StatusCodes.OK);
    expect(soilDataRes.body.length).toBe(0); // Should have no data
  });

  it('Should retrieve data from multiple geometries', async () => {
    // Create synthetic data in two separate areas
    const data1 = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [0, 0, 5, 5],
      id: 1003,
      soilPropertyNames: ['multi1'],
      featureCount: 10,
    });
    const data2 = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [10, 10, 15, 15],
      id: 1004,
      soilPropertyNames: ['multi2'],
      featureCount: 10,
    });

    // Create a data filter with geometries covering both areas
    const filterPayload = {
      parameters: {},
      geometries: [
        {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [5, 0],
              [5, 5],
              [0, 5],
              [0, 0],
            ],
          ],
        },
        {
          type: 'Polygon',
          coordinates: [
            [
              [10, 10],
              [15, 10],
              [15, 15],
              [10, 15],
              [10, 10],
            ],
          ],
        },
      ],
    };
    const filterRes = await request(app).post('/data-filters').send(filterPayload);
    expect(filterRes.statusCode).toBe(StatusCodes.CREATED);
    const filterId = filterRes.body.id;

    // Call soil-data endpoint with both datasets
    const datasets = `${data1.dataset.slug},${data2.dataset.slug}`;
    const soilDataRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${datasets}&limit=100`);
    expect(soilDataRes.statusCode).toBe(StatusCodes.OK);
    expect(soilDataRes.body.length).toBeGreaterThan(0); // Should have data from both areas
    // Verify data contains entries from both soil properties
    const soilProperties = soilDataRes.body.map((item: any) => item.soil_property);
    expect(soilProperties).toContain('multi1');
    expect(soilProperties).toContain('multi2');
    // Verify data contains entries from both datasets
    const datasetIds = soilDataRes.body.map((item: any) => item.dataset_id);
    expect(datasetIds).toContain(data1.dataset.slug);
    expect(datasetIds).toContain(data2.dataset.slug);
  });

  it('Should sort data in ascending and descending order', async () => {
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [0, 0, 10, 10],
      id: 1005,
      soilPropertyNames: ['sort_test'],
      featureCount: 5,
    });

    // Create a data filter covering the entire extent
    const filterId = await createFilter([0, 0, 10, 10]);

    // Get data sorted by value ascending
    const ascRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100&sort=value`);
    expect(ascRes.statusCode).toBe(StatusCodes.OK);
    expect(ascRes.body.length).toBeGreaterThan(1);

    // Get data sorted by value descending
    const descRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100&sort=-value`);
    expect(descRes.statusCode).toBe(StatusCodes.OK);
    expect(descRes.body.length).toBe(ascRes.body.length);

    // Verify that the values are in reverse order
    const ascValues = ascRes.body.map((item: any) => item.value);
    const descValues = descRes.body.map((item: any) => item.value);
    expect(descValues).toEqual(ascValues.reverse());
  });

  it('Should respect limit parameter for pagination', async () => {
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [0, 0, 10, 10],
      id: 1006,
      soilPropertyNames: ['limit_test'],
      featureCount: 10, // Create 10 features to ensure we have enough data
    });

    // Create a data filter covering the entire extent
    const filterId = await createFilter([0, 0, 10, 10]);

    // Get data with limit of 3
    const limitedRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=3`);
    expect(limitedRes.statusCode).toBe(StatusCodes.OK);
    expect(limitedRes.body.length).toBe(3);

    // Get data with limit of 5
    const limitedRes2 = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=5`);
    expect(limitedRes2.statusCode).toBe(StatusCodes.OK);
    expect(limitedRes2.body.length).toBe(5);

    // Get data with no limit (should default to some reasonable number)
    const unlimitedRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}`);
    expect(unlimitedRes.statusCode).toBe(StatusCodes.OK);
    expect(unlimitedRes.body.length).toBeGreaterThan(0);
  });

  it('Should support cursor-based pagination', async () => {
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [0, 0, 10, 10],
      id: 1007,
      soilPropertyNames: ['cursor_test'],
      featureCount: 8,
    });

    // Create a data filter covering the entire extent
    const filterId = await createFilter([0, 0, 10, 10]);

    // Get first page with limit 3
    const firstPageRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=3`);
    expect(firstPageRes.statusCode).toBe(StatusCodes.OK);
    expect(firstPageRes.body.length).toBe(3);
    const firstPageIds = firstPageRes.body.map((item: any) => item.id || item.value);

    // Get second page using cursor from last item of first page
    const lastItemCursor = firstPageRes.body[firstPageRes.body.length - 1].cursor;
    const secondPageRes = await request(app).get(
      `/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=3&cursor=${lastItemCursor}`,
    );
    expect(secondPageRes.statusCode).toBe(StatusCodes.OK);
    expect(secondPageRes.body.length).toBe(3);
    const secondPageIds = secondPageRes.body.map((item: any) => item.id);

    // Verify no overlap between pages
    const overlap = firstPageIds.filter((id: any) => secondPageIds.includes(id));
    expect(overlap.length).toBe(0);

    // Get third page
    const lastItemCursor2 = secondPageRes.body[secondPageRes.body.length - 1].cursor;
    const thirdPageRes = await request(app).get(
      `/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=3&cursor=${lastItemCursor2}`,
    );
    expect(thirdPageRes.statusCode).toBe(StatusCodes.OK);
    expect(thirdPageRes.body.length).toBe(2); // Should have remaining 2 items
  });

  it('Should sort by different fields correctly', async () => {
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [0, 0, 10, 10],
      id: 1008,
      soilPropertyNames: ['sort_field_test'],
      featureCount: 5,
    });

    // Create a data filter covering the entire extent
    const filterId = await createFilter([0, 0, 10, 10]);

    // Test sorting by dataset (should be consistent since all same dataset)
    const datasetAscRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100&sort=dataset_id`);
    expect(datasetAscRes.statusCode).toBe(StatusCodes.OK);
    expect(datasetAscRes.body.length).toBeGreaterThan(0);

    const datasetDescRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100&sort=-dataset_id`);
    expect(datasetDescRes.statusCode).toBe(StatusCodes.OK);
    expect(datasetDescRes.body.length).toBe(datasetAscRes.body.length);

    // Test sorting by soil_property
    const propertyAscRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100&sort=soil_property`);
    expect(propertyAscRes.statusCode).toBe(StatusCodes.OK);

    const propertyDescRes = await request(app).get(
      `/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100&sort=-soil_property`,
    );
    expect(propertyDescRes.statusCode).toBe(StatusCodes.OK);
  });

  it('Should combine pagination and sorting correctly', async () => {
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [0, 0, 10, 10],
      id: 1009,
      soilPropertyNames: ['combined_test'],
      featureCount: 7,
    });

    // Create a data filter covering the entire extent
    const filterId = await createFilter([0, 0, 10, 10]);

    // Get all data sorted by value ascending to establish baseline
    const allDataAsc = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100&sort=value`);
    expect(allDataAsc.statusCode).toBe(StatusCodes.OK);
    expect(allDataAsc.body.length).toBe(7);

    // Get first 3 items with ascending sort
    const firstPageAsc = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=3&sort=value`);
    expect(firstPageAsc.statusCode).toBe(StatusCodes.OK);
    expect(firstPageAsc.body.length).toBe(3);

    // Verify first page items are in ascending order
    const firstPageValues = firstPageAsc.body.map((item: any) => item.value);
    for (let i = 1; i < firstPageValues.length; i++) {
      expect(firstPageValues[i]).toBeGreaterThanOrEqual(firstPageValues[i - 1]);
    }

    // Get next page with cursor
    const lastItemCursor = firstPageAsc.body[2].cursor;
    const secondPageAsc = await request(app).get(
      `/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=3&cursor=${lastItemCursor}&sort=value`,
    );
    expect(secondPageAsc.statusCode).toBe(StatusCodes.OK);
    expect(secondPageAsc.body.length).toBeGreaterThan(0); // Should have remaining items

    // Verify second page items are also in ascending order
    const secondPageValues = secondPageAsc.body.map((item: any) => item.value);
    for (let i = 1; i < secondPageValues.length; i++) {
      expect(secondPageValues[i]).toBeGreaterThanOrEqual(secondPageValues[i - 1]);
    }

    // Test descending sort with pagination
    const firstPageDesc = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=3&sort=-value`);
    expect(firstPageDesc.statusCode).toBe(StatusCodes.OK);
    expect(firstPageDesc.body.length).toBe(3);

    // Verify first page items are in descending order
    const firstPageDescValues = firstPageDesc.body.map((item: any) => item.value);
    for (let i = 1; i < firstPageDescValues.length; i++) {
      expect(firstPageDescValues[i]).toBeLessThanOrEqual(firstPageDescValues[i - 1]);
    }
  });

  it('Should retrieve data using property filtering', async () => {
    const data1 = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [0, 0, 5, 5],
      id: 1003,
      soilPropertyNames: ['prop1'],
      featureCount: 5,
    });
    const data2 = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [10, 10, 15, 15],
      id: 1004,
      soilPropertyNames: ['prop2'],
      featureCount: 5,
    });

    // Create a data filter covering the entire extent selecting only 'prop1'
    const filterId = await createFilter([0, 0, 20, 20], { soil_properties: ['prop1'] });

    // Call soil-data endpoint with both datasets
    const datasets = `${data1.dataset.slug},${data2.dataset.slug}`;
    const soilDataRes = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${datasets}`);
    expect(soilDataRes.statusCode).toBe(StatusCodes.OK);
    expect(soilDataRes.body.length).toBe(5);
    // Verify data contains entries only for soil property 'prop1'
    const soilProperties = soilDataRes.body.map((item: any) => item.soil_property);
    expect(soilProperties).toContain('prop1');
    expect(soilProperties).not.toContain('prop2');
    // Verify data contains entries from only dataset1
    const datasetIds = soilDataRes.body.map((item: any) => item.dataset_id);
    expect(datasetIds).toContain(data1.dataset.slug);
    expect(datasetIds).not.toContain(data2.dataset.slug);
  });

  it.each([
    [null, null],
    ['2020-01-01', '2020-01-01'],
    ['2020-01', '2020-01'],
  ])('Should load data', async (sampling_date, expected_sampling_date) => {
    const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
      ...syntheticIngestionDataOptions,
      createTable: false,
    });
    const token = await getDataAdminToken();
    const payload = [
      {
        sampling_date,
        license: 'test_license_raw_data',
        horizon: null,
        max_depth: 30,
        min_depth: 0,
        bdfi33: '2',
        bdfiod: '8',
        geometry: { type: 'Point', coordinates: [-148.0432434, 64.814888] },
      },
    ];

    // Call soil-data endpoint
    const soilDataRes = await request(app)
      .post(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
      .set('Authorization', `Bearer ${token}`)
      .send(payload);
    expect(soilDataRes.statusCode).toBe(StatusCodes.CREATED);
    // Verify that one feature (one geom), one layer (one combination of date/license/min and max depth/horizon),
    // two dataset layers (two combinations of feature/layer/soil property), and two observations (two combinations of soil property/procedure) have been created.
    const createdData = await getLoadedDataCount();
    expect(createdData.n_features).toBe(1);
    expect(createdData.n_layers).toBe(1);
    expect(createdData.n_dataset_layers).toBe(2);
    expect(createdData.n_observations).toBe(2);
    // Verify sampling date. The Dataset is still PENDING, so only a Privileged caller can read it back
    const dataResponse = await request(app).get(`/soil-data`).set('Authorization', `Bearer ${token}`).query({ datasets: dataset.slug });
    const data = dataResponse.body;
    expect(data.length).toBe(2);
    for (const item of data) {
      expect(item.sampling_date).toBe(expected_sampling_date);
    }
  });

  it('Vector rows should carry their data type and no resolution', async () => {
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [0, 0, 10, 10],
      featureGeometryType: GISDataType.POLYGONAL,
      featureCount: 3,
    });
    const filterId = await createFilter([0, 0, 10, 10]);

    const res = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100`);
    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body.length).toBe(3);
    for (const row of res.body) {
      expect(row.gis_datatype).toBe(GISDataType.POLYGONAL);
      expect(row.resolution_m).toBeNull();
      expect(row.reference_period_start).toBeNull();
      expect(row.reference_period_stop).toBeNull();
    }
  });

  it('Raster datasets should return one row per pixel touching the filter geometry', async () => {
    const layer = await addRasterData(undefined, {
      dataset: 'soil-data-raster-route',
      dataset_status: IngestionStatus.PUBLISHED,
      visibility: 'public',
      layerFields: { min_depth: 0, max_depth: 5, reference_period_start: '2010', reference_period_stop: '2020-06' },
    });
    // ~0.0001° square inside pixel (col 174, row 153) of the default fixture, whose value is 48
    const filterId = await createFilter([-80.79955, -33.75055, -80.79945, -33.75045]);

    const res = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${layer.dataset.slug}&limit=100`);
    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toHaveLength(1);
    const [row] = res.body;
    expect(row).toMatchObject({
      id: `${layer.id}:153:174`,
      dataset_id: layer.dataset.slug,
      gis_datatype: GISDataType.RASTER,
      soil_property: layer.soil_property.slug,
      value: 48,
      sampling_date: null,
      min_depth: 0,
      max_depth: 5,
      resolution_m: layer.resolution_m,
      reference_period_start: '2010',
      reference_period_stop: '2020-06',
    });
    expect(row.geometry.type).toBe('Polygon');
    expect(row.geometry.coordinates[0]).toHaveLength(5);

    // The last row's cursor continues past it: there is nothing after the only pixel
    const next = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${layer.dataset.slug}&limit=100&cursor=${row.cursor}`);
    expect(next.statusCode).toBe(StatusCodes.OK);
    expect(next.body).toEqual([]);
  });

  describe('Loading a categorical property', () => {
    // bdfi33 maps to 'Bulk Density' in the synthetic mapping; giving that property classes makes
    // the column categorical without needing a mapping of its own.
    const loadWithClasses = async (classes: object, bdfi33: unknown) => {
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        columnMapping: {
          depthrange: 'depth',
          date: 'sampling_date',
          licence: 'license',
          layer_name: 'horizon',
          bdfi33: {
            property_name: 'USDA texture',
            standard_unit: 'code 1-12',
            classes,
          },
          bdfiod: {
            property_name: 'Bulk Density',
            procedure_name: 'Fine earth oven dry',
            conversion_formula: 'x/10',
            original_unit: 'kg/cm3',
            standard_unit: 'mmolc/dm3',
          },
        },
        createTable: false,
      });
      const payload = [
        {
          sampling_date: null,
          license: 'test_license_raw_data',
          horizon: null,
          max_depth: 30,
          min_depth: 0,
          bdfi33,
          bdfiod: '8',
          geometry: { type: 'Point', coordinates: [-148.0432434, 64.814888] },
        },
      ];
      return request(app)
        .post(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
        .set('Authorization', `Bearer ${await getDataAdminToken()}`)
        .send(payload);
    };

    it('stores a 0 that is one of the classes', async () => {
      const res = await loadWithClasses({ '0': { label: 'None' }, '1': { label: 'Some' } }, 0);
      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect((await getLoadedDataCount()).n_observations).toBe(2);
    });

    it.each([0, '13'])('rejects %p, which is not one of the classes, and loads nothing from the request', async value => {
      const res = await loadWithClasses({ '1': { label: 'Some' } }, value);
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(res.body.detail).toContain(`${Number(value)} is not one of them`);
      expect((await getLoadedDataCount()).n_observations).toBe(0);
    });

    it('rejects a non-numeric value and loads nothing from the request', async () => {
      const res = await loadWithClasses({ '1': { label: 'Clay' } }, 'Clay');
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(res.body.detail).toContain('"bdfi33" holds class codes and must be numeric');
      expect((await getLoadedDataCount()).n_observations).toBe(0);
    });
  });

  describe('Loading depths (stored as smallint)', () => {
    const loadWithDepths = async (min_depth: number, max_depth: number) => {
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions, createTable: false });
      const payload = [
        {
          sampling_date: null,
          license: 'test_license_raw_data',
          horizon: null,
          min_depth,
          max_depth,
          bdfi33: '1',
          bdfiod: '8',
          geometry: { type: 'Point', coordinates: [-148.0432434, 64.814888] },
        },
      ];
      return request(app)
        .post(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
        .set('Authorization', `Bearer ${await getDataAdminToken()}`)
        .send(payload);
    };

    // Only the named field is out of bounds, so the 400 can only be for it
    it.each([
      ['max_depth', 0, 32768],
      ['min_depth', 32768, 30],
    ])('refuses a %s deeper than 32,767 cm with a 400 and loads nothing', async (field, minDepth, maxDepth) => {
      const res = await loadWithDepths(minDepth, maxDepth);
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(res.body.detail).toContain(field);
      expect((await getLoadedDataCount()).n_observations).toBe(0);
    });

    it('loads a max_depth of exactly 32,767 cm', async () => {
      const res = await loadWithDepths(0, 32767);
      expect(res.statusCode).toBe(StatusCodes.CREATED);
    });
  });

  describe('Datasets that are not Published (docs/adr/0057)', () => {
    const addDatasetAt = async (id: number, status: IngestionStatus, visibility: 'public' | 'private' = 'public') => {
      const { dataset } = await addSyntheticData({ ...syntheticDataOptions, id, soilPropertyNames: [`ph_${id}`], featureCount: 2 });
      dataset.status = status;
      dataset.visibility = visibility;
      return await dataset.save();
    };

    it('are absent to a non-privileged caller', async () => {
      const dataset = await addDatasetAt(1010, IngestionStatus.LOADED);
      const res = await request(app).get('/soil-data').query({ datasets: dataset.slug, limit: 100 });
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual([]);
    });

    it('answer no 403 when private, which would confirm that they exist', async () => {
      const dataset = await addDatasetAt(1011, IngestionStatus.LOADED, 'private');
      const res = await request(app).get('/soil-data').query({ datasets: dataset.slug, limit: 100 });
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual([]);

      // Once Published, the same request is refused: the 200 above is not for want of an entitlement check
      dataset.status = IngestionStatus.PUBLISHED;
      await dataset.save();
      const published = await request(app).get('/soil-data').query({ datasets: dataset.slug, limit: 100 });
      expect(published.statusCode).toBe(StatusCodes.FORBIDDEN);
    });

    it('leave the Published Datasets requested with them untouched', async () => {
      const published = await addDatasetAt(1012, IngestionStatus.PUBLISHED);
      const loaded = await addDatasetAt(1013, IngestionStatus.LOADED);
      const res = await request(app)
        .get('/soil-data')
        .query({ datasets: `${published.slug},${loaded.slug}`, limit: 100 });
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toHaveLength(2);
      expect(res.body.every((row: any) => row.dataset_id === published.slug)).toBe(true);
    });

    it('are readable by a Privileged caller', async () => {
      const dataset = await addDatasetAt(1014, IngestionStatus.LOADED, 'private');
      const res = await request(app)
        .get('/soil-data')
        .set('Authorization', `Bearer ${await getDataAdminToken()}`)
        .query({ datasets: dataset.slug, limit: 100 });
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toHaveLength(2);
    });
  });

  describe('Datasets named by an old slug (docs/adr/0071)', () => {
    const addRenamedDataset = async (id: number, visibility: 'public' | 'private') => {
      const { dataset } = await addSyntheticData({ ...syntheticDataOptions, id, soilPropertyNames: [`ph_${id}`], featureCount: 2 });
      const repo = (await getDataSource()).getRepository(DatasetEntity);
      await repo.update({ id: dataset.id }, { name: `${dataset.name} renamed`, visibility });
      const renamed = await repo.findOneByOrFail({ id: dataset.id });
      expect(renamed.slug).not.toBe(dataset.slug);
      return { oldSlug: dataset.slug, currentSlug: renamed.slug };
    };

    it('return its rows, under the current slug', async () => {
      const { oldSlug, currentSlug } = await addRenamedDataset(1015, 'public');
      const res = await request(app).get('/soil-data').query({ datasets: oldSlug, limit: 100 });
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toHaveLength(2);
      expect(res.body.every((row: any) => row.dataset_id === currentSlug)).toBe(true);
    });

    it('are refused when private, as by the current slug', async () => {
      const { oldSlug } = await addRenamedDataset(1016, 'private');
      const res = await request(app).get('/soil-data').query({ datasets: oldSlug, limit: 100 });
      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    });
  });

  it('Dataset license should be returned if no license is available at layer level', async () => {
    const spatial_extent = [0, 0, 10, 10];
    const datasetLicense = 'dataset license';
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent,
      datasetLicense,
    });

    // Create a data filter covering the entire extent
    const filterId = await createFilter(spatial_extent);

    const res = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}`);
    expect(res.statusCode).toBe(StatusCodes.OK);
    const licenses = res.body.map((r: any) => r.license_name);
    licenses.forEach((l: string) => expect(l).toBe(datasetLicense));
  });

  it('Sorts and paginates by license_name as returned, including the dataset licence fallback', async () => {
    const spatial_extent = [0, 0, 10, 10];
    // Three layers, two features each: A0 and A2 get their own licence, A1 falls back to the dataset's,
    // which sorts between them
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      id: 1010,
      spatial_extent,
      featureCount: 2,
      depthLayers: 3,
      datasetLicense: 'm fallback licence 1010',
    });
    const first = await addLicense('a layer licence 1010');
    const last = await addLicense('z layer licence 1010');
    const dataSource = await getDataSource();
    const setLayerLicense = (horizon: string, licenseId: string) =>
      dataSource.query(
        `UPDATE layers SET license = $1
         WHERE horizon = $2 AND id IN (SELECT layer_id FROM dataset_layers WHERE dataset_id = $3)`,
        [licenseId, horizon, dataset.id],
      );
    await setLayerLicense('A0', first.id);
    await setLayerLicense('A2', last.id);

    const filterId = await createFilter(spatial_extent);
    const expected = [first.name, first.name, 'm fallback licence 1010', 'm fallback licence 1010', last.name, last.name];

    for (const [sort, order] of [
      ['license_name', expected],
      ['-license_name', [...expected].reverse()],
    ] as const) {
      const all = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${dataset.slug}&limit=100&sort=${sort}`);
      expect(all.statusCode).toBe(StatusCodes.OK);
      expect(all.body.map((r: any) => r.license_name)).toEqual(order);

      // Pages of 2 end on a fallback row, whose cursor value only the projected expression matches
      const paged: any[] = [];
      let cursor: string | undefined;
      do {
        const page = await request(app)
          .get(`/soil-data`)
          .query({ filterId, datasets: dataset.slug, limit: 2, sort, ...(cursor ? { cursor } : {}) });
        expect(page.statusCode).toBe(StatusCodes.OK);
        paged.push(...page.body);
        cursor = page.body.length === 2 ? page.body[1].cursor : undefined;
      } while (cursor);
      expect(paged.map(r => r.id)).toEqual(all.body.map((r: any) => r.id));
    }
  });
});

const createFilter = async (spatial_extent: number[], parameters = {}): Promise<string> => {
  const polygon = getPolygonFromBbox(spatial_extent);
  // Create a data filter covering the entire extent
  const filterPayload = {
    parameters,
    geometries: [polygon],
  };
  const filterRes = await request(app).post('/data-filters').send(filterPayload);
  expect(filterRes.statusCode).toBe(StatusCodes.CREATED);
  return filterRes.body.id;
};
