import { describe, expect, it } from '@jest/globals';
import { MultiPolygon, Polygon } from 'geojson';
import { unitsFromRasterFilter } from '../../../src/jobs/runs/extractUnits';
import { FilterCriteria } from '../../../src/interfaces/DatasetFilter';
import { RequestData } from '../../../src/interfaces/RequestData';
import { getEntityManager } from '../../../src/utils/data-source';
import { getPolygonFromBbox } from '../../../src/utils/geometry';
import { geographicResolutionM } from '../../../src/utils/raster';
import { addCategoricalRasterFilter, addLabelledRasterFilter, makeFilter } from '../../helper';

// docs/adr/0086. 1° pixels from (0, 0) to (4, 4), the first row on top. 40 has no label, and 10
// and 30 share one.
const GRID = [
  [10, 10, 20, 20],
  [10, 10, 20, 20],
  [30, 30, 40, 40],
  [30, 30, 40, 40],
];
const MAPPINGS = { '10': 'Cropland', '20': 'Grassland', '30': 'Cropland' };
// Cuts every value's region: what is left of each is 1.5° × 1.5°
const AOI = getPolygonFromBbox([0.5, 0.5, 3.5, 3.5]);

const resolve = async (
  rasterFilterId: string,
  options: { aoi?: Polygon | MultiPolygon; parameters?: FilterCriteria; maxUnits?: number; maxPixels?: number } = {},
) => {
  const entityManager = await getEntityManager();
  const filter = await makeFilter(entityManager, options.aoi ?? AOI, options.parameters ?? {});
  return unitsFromRasterFilter({ entityManager, entitlements: {} } as RequestData, {
    filter,
    rasterFilterId,
    maxUnits: options.maxUnits ?? 10,
    maxPixels: options.maxPixels ?? 1000,
  });
};

const failureCode = (promise: Promise<unknown>): Promise<string | undefined> =>
  promise.then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );

const derivedFilter = async (id: string): Promise<{ source_raster_filter_id?: string; parameters: FilterCriteria }> => {
  const [row] = await (await getEntityManager()).query('SELECT filter FROM data_filters WHERE id = $1', [id]);
  return row.filter;
};

describe('unitsFromRasterFilter', () => {
  it('makes one Unit per labelled value found in the AOI, cut to it and labelled from the mappings', async () => {
    await addCategoricalRasterFilter('rfu_values', GRID, MAPPINGS);

    const { units, unitIds, derivedFilterId } = await resolve('rfu_values');

    expect(
      units.map(({ pixel_value, label, raster_filter_id, raster_resolution_m }) => ({
        pixel_value,
        label,
        raster_filter_id,
        raster_resolution_m,
      })),
    ).toEqual(
      [
        [10, 'Cropland'],
        [20, 'Grassland'],
        [30, 'Cropland'],
      ].map(([pixel_value, label]) => ({
        pixel_value,
        label,
        raster_filter_id: 'rfu_values',
        raster_resolution_m: geographicResolutionM(1),
      })),
    );
    const areas: { area: number }[] = await (
      await getEntityManager()
    ).query('SELECT ST_Area(geom) AS area FROM user_geometries WHERE id = ANY($1::uuid[])', [unitIds]);
    for (const { area } of areas) {
      expect(area).toBeCloseTo(2.25, 6);
    }
    expect(await derivedFilter(derivedFilterId!)).toMatchObject({ source_raster_filter_id: 'rfu_values' });
  });

  it("takes only the values the Filter selects, and leaves this Raster Filter out of the Derived Filter's criteria", async () => {
    await addCategoricalRasterFilter('rfu_selected', GRID, MAPPINGS);

    const { units, derivedFilterId } = await resolve('rfu_selected', {
      parameters: { raster_filters: { rfu_selected: [20], soil_groups: [5] } },
    });

    expect(units.map(unit => unit.pixel_value)).toEqual([20]);
    expect((await derivedFilter(derivedFilterId!)).parameters).toEqual({ raster_filters: { soil_groups: [5] } });
  });

  it('reads the finest level that covers the AOI within the pixel budget', async () => {
    await addCategoricalRasterFilter('rfu_levels', GRID, MAPPINGS, [2]);

    // The AOI is 9 square degrees: 9 base pixels, 2.25 of the o_2 table's
    expect((await resolve('rfu_levels', { maxPixels: 9 })).units[0]!.raster_resolution_m).toBe(geographicResolutionM(1));
    expect((await resolve('rfu_levels', { maxPixels: 5 })).units[0]!.raster_resolution_m).toBe(geographicResolutionM(2));
    expect(await failureCode(resolve('rfu_levels', { maxPixels: 2 }))).toBe('RUN_RASTER_UNITS_AOI_TOO_LARGE');
  });

  it("counts the AOI's bounding box, not its area, so small geometries far apart read a coarser level", async () => {
    await addCategoricalRasterFilter('rfu_spread', GRID, MAPPINGS, [2]);
    // Two 0.5° squares in opposite corners: 0.5 square degrees of area, which would pass any budget
    // here at the base level, but a 3.5° × 3.5° box: 12.25 base pixels, and about 3 of the o_2 table's
    const spread: MultiPolygon = {
      type: 'MultiPolygon',
      coordinates: [getPolygonFromBbox([0.25, 0.25, 0.75, 0.75]).coordinates, getPolygonFromBbox([3.25, 3.25, 3.75, 3.75]).coordinates],
    };

    const { units } = await resolve('rfu_spread', { aoi: spread, maxPixels: 5 });
    expect(units.map(({ pixel_value, raster_resolution_m }) => ({ pixel_value, raster_resolution_m }))).toEqual([
      { pixel_value: 20, raster_resolution_m: geographicResolutionM(2) },
      { pixel_value: 30, raster_resolution_m: geographicResolutionM(2) },
    ]);
    expect(await failureCode(resolve('rfu_spread', { aoi: spread, maxPixels: 2 }))).toBe('RUN_RASTER_UNITS_AOI_TOO_LARGE');
  });

  it('fails before writing anything when more values are found than the cap', async () => {
    await addCategoricalRasterFilter('rfu_cap', GRID, MAPPINGS);
    const entityManager = await getEntityManager();
    const filter = await makeFilter(entityManager, getPolygonFromBbox([0.25, 0.25, 3.75, 3.75]));
    const count = async () =>
      (await entityManager.query('SELECT (SELECT COUNT(*) FROM user_geometries) + (SELECT COUNT(*) FROM data_filters) AS n'))[0].n;
    const before = await count();

    const run = unitsFromRasterFilter({ entityManager, entitlements: {} } as RequestData, {
      filter,
      rasterFilterId: 'rfu_cap',
      maxUnits: 2,
      maxPixels: 1000,
    });

    expect(await failureCode(run)).toBe('RUN_TOO_MANY_UNITS');
    expect(await count()).toBe(before);
  });

  it('fails when the Raster Filter cannot be selected, or has no labelled value in the AOI', async () => {
    await addLabelledRasterFilter('rfu_inactive', false);
    await addCategoricalRasterFilter('rfu_elsewhere', GRID, MAPPINGS);

    expect(await failureCode(resolve('rfu_inactive'))).toBe('RUN_RASTER_FILTER_UNAVAILABLE');
    expect(await failureCode(resolve('rfu_unknown'))).toBe('RUN_RASTER_FILTER_UNAVAILABLE');
    expect(await failureCode(resolve('rfu_elsewhere', { aoi: getPolygonFromBbox([10, 10, 11, 11]) }))).toBe('RUN_NO_RASTER_UNITS');
  });
});
