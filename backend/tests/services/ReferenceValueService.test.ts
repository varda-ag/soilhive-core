import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect } from '@jest/globals';
import type { ReferenceCandidate } from '../../src/data-layer/ReferenceLayers';
import {
  chooseReferenceValues,
  dateSpan,
  periodRank,
  periodSpan,
  sampleReferenceValues,
  type ReferenceSampler,
  type SamplingRow,
} from '../../src/services/ReferenceValueService';
import { DataCleaningConfig } from '../../src/interfaces/DataMapping';
import { IngestionStatus, UnitConversionType } from '../../src/types/data';
import { addFile, addRasterData } from '../../src/utils/mock';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { getRawTableName, getReferenceTableName } from '../../src/utils/utils';

const utc = (text: string) => Date.parse(`${text}Z`);

describe('dateSpan', () => {
  it.each([
    ['2020', '2020-01-01T00:00:00.000', '2020-12-31T23:59:59.999'],
    ['2020-02', '2020-02-01T00:00:00.000', '2020-02-29T23:59:59.999'],
    ['2020-02-29', '2020-02-29T00:00:00.000', '2020-02-29T23:59:59.999'],
    ['2020-02-29T10:00:00', '2020-02-29T00:00:00.000', '2020-02-29T23:59:59.999'],
  ])('reads %s as the span it covers', (text, first, last) => {
    expect(dateSpan(text)).toEqual({ first: utc(first), last: utc(last) });
  });

  it.each([null, '', '20', '2020-13', '2021-02-29', '05/06/2020', 'spring 2020'])('gives no span for %p', text => {
    expect(dateSpan(text)).toBeNull();
  });
});

describe('periodSpan and periodRank', () => {
  it('takes a missing end from the other one, and nothing from neither', () => {
    expect(periodSpan('2010', '2015')).toEqual({ first: utc('2010-01-01T00:00:00.000'), last: utc('2015-12-31T23:59:59.999') });
    expect(periodSpan('2010', null)).toEqual(dateSpan('2010'));
    expect(periodSpan(null, '2015')).toEqual(dateSpan('2015'));
    expect(periodSpan(null, null)).toBeNull();
  });

  it('ranks an overlapping period first, then the nearest; for an undated row the latest; no period last', () => {
    const date = dateSpan('2012-06-01');
    const overlapping = { periodStart: '2010', periodStop: '2015' };
    const near = { periodStart: '2016', periodStop: '2017' };
    const far = { periodStart: '1990', periodStop: '1995' };
    const none = { periodStart: null, periodStop: null };

    expect(periodRank(overlapping, date)).toBe(0);
    expect(periodRank(near, date)).toBeGreaterThan(0);
    expect(periodRank(near, date)).toBeLessThan(periodRank(far, date));
    expect(periodRank(none, date)).toBe(Infinity);

    expect(periodRank(near, null)).toBeLessThan(periodRank(overlapping, null));
    expect(periodRank(none, null)).toBe(Infinity);
  });
});

const candidate = (id: string, overrides: Partial<ReferenceCandidate> = {}): ReferenceCandidate => ({
  rasterLayerId: id,
  datasetId: `${id}-dataset`,
  datasetSlug: `${id}-dataset`,
  soilPropertyCode: 'BulDfine',
  filePath: `${id}.tif`,
  wkt: null,
  band: 1,
  nodata: -9999,
  resolutionM: 250,
  minDepth: 0,
  maxDepth: 30,
  depthRange: 15,
  periodStart: null,
  periodStop: null,
  createdAt: new Date('2024-01-01'),
  ...overrides,
});

const row = (recordId: number, overrides: Partial<SamplingRow> = {}): SamplingRow => ({
  recordId,
  geometry: { type: 'Point', coordinates: [0, 0] },
  depthRange: 15,
  date: null,
  ...overrides,
});

/** A sampler that answers from a table: values[rasterLayerId][recordId], absent for no value. */
const fakeSampler = (values: Record<string, Record<number, number>>) => {
  const calls: { id: string; recordIds: number[] }[] = [];
  const sample: ReferenceSampler = async (c, rows) => {
    calls.push({ id: c.rasterLayerId, recordIds: rows.map(r => r.recordId) });
    return rows.map(r => values[c.rasterLayerId]?.[r.recordId] ?? null);
  };
  return { sample, calls };
};

const byRecord = (rows: SamplingRow[], chosen: Map<number, { value: number; rasterLayerId: string }>) =>
  Object.fromEntries([...chosen.entries()].map(([i, v]) => [rows[i]!.recordId, v]));

describe('chooseReferenceValues', () => {
  it('fills the rows a finer map leaves from a coarser one, and only those', async () => {
    const rows = [row(1), row(2)];
    const national = candidate('national', { resolutionM: 90 });
    const global = candidate('global', { resolutionM: 1000 });
    // Row 2 is in a gap of the national map
    const { sample, calls } = fakeSampler({ national: { 1: 1.2 }, global: { 1: 1.5, 2: 1.5 } });

    const chosen = byRecord(rows, await chooseReferenceValues(rows, [national, global], sample));

    expect(chosen).toEqual({ 1: { value: 1.2, rasterLayerId: 'national' }, 2: { value: 1.5, rasterLayerId: 'global' } });
    expect(calls).toEqual([
      { id: 'national', recordIds: [1, 2] },
      { id: 'global', recordIds: [2] },
    ]);
  });

  it('matches a row only to maps of its Standard Depth Range, and a row with no depth only to maps with none', async () => {
    const rows = [row(1, { depthRange: 0 }), row(2, { depthRange: null }), row(3)];
    const topsoil = candidate('topsoil', { depthRange: 0 });
    const noDepth = candidate('no-depth', { minDepth: null, maxDepth: null, depthRange: null });
    const subsoil = candidate('subsoil');
    const all = { 1: 1, 2: 2, 3: 3 };
    const { sample } = fakeSampler({ topsoil: all, 'no-depth': all, subsoil: all });

    const chosen = byRecord(rows, await chooseReferenceValues(rows, [topsoil, noDepth, subsoil], sample));

    expect(chosen).toEqual({
      1: { value: 1, rasterLayerId: 'topsoil' },
      2: { value: 2, rasterLayerId: 'no-depth' },
      3: { value: 3, rasterLayerId: 'subsoil' },
    });
  });

  it('among maps of one resolution, takes the period that overlaps the date, else the nearest, else the oldest map', async () => {
    const rows = [
      row(1, { date: dateSpan('2012-06-01') }),
      row(2, { date: dateSpan('2019-01-01') }),
      row(3, { date: dateSpan('1980') }),
      row(4, { date: null }),
    ];
    // Oldest first, as findReferenceCandidates gives them
    const early = candidate('early', { periodStart: '2000', periodStop: '2005' });
    const middle = candidate('middle', { periodStart: '2010', periodStop: '2015' });
    const late = candidate('late', { periodStart: '2020', periodStop: '2022' });
    const all = { 1: 1, 2: 2, 3: 3, 4: 4 };
    const { sample } = fakeSampler({ early: all, middle: all, late: all });

    const chosen = byRecord(rows, await chooseReferenceValues(rows, [early, middle, late], sample));

    expect(chosen[1]!.rasterLayerId).toBe('middle'); // overlaps
    expect(chosen[2]!.rasterLayerId).toBe('late'); // nearest
    expect(chosen[3]!.rasterLayerId).toBe('early'); // nearest
    expect(chosen[4]!.rasterLayerId).toBe('late'); // undated: the latest period
  });

  it('breaks a tie with the oldest map', async () => {
    const rows = [row(1, { date: dateSpan('2012') })];
    const older = candidate('older', { periodStart: '2010', periodStop: '2015' });
    const newer = candidate('newer', { periodStart: '2011', periodStop: '2013' });
    const { sample } = fakeSampler({ older: { 1: 1 }, newer: { 1: 2 } });

    expect(byRecord(rows, await chooseReferenceValues(rows, [older, newer], sample))[1]!.rasterLayerId).toBe('older');
  });

  it('leaves out rows no map has a value for', async () => {
    const rows = [row(1), row(2)];
    const { sample } = fakeSampler({ only: { 1: 1 } });
    expect(byRecord(rows, await chooseReferenceValues(rows, [candidate('only')], sample))).toEqual({
      1: { value: 1, rasterLayerId: 'only' },
    });
  });
});

/**
 * A small north-up EPSG:4326 GeoTIFF from an ASCII grid: `rows` from north to south, -9999 for no
 * data. Written under the worker's temp dir, which addRasterData reads from like any local File.
 */
const writeGrid = (name: string, xll: number, yll: number, cellSize: number, rows: number[][]): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reference-maps-'));
  const asc = path.join(dir, `${name}.asc`);
  const tif = path.join(dir, `${name}.tif`);
  fs.writeFileSync(
    asc,
    [
      `ncols ${rows[0]!.length}`,
      `nrows ${rows.length}`,
      `xllcorner ${xll}`,
      `yllcorner ${yll}`,
      `cellsize ${cellSize}`,
      'NODATA_value -9999',
      ...rows.map(r => r.join(' ')),
    ].join('\n') + '\n',
  );
  execFileSync('gdal_translate', ['-q', '-of', 'COG', '-ot', 'Float32', '-a_srs', 'EPSG:4326', asc, tif]);
  return tif;
};

describe('sampleReferenceValues', () => {
  const addMaps = async () => {
    // Fine: 0.5° over lon 0..2, lat 0..2, with no data in its north-west cell
    const national = writeGrid('national', 0, 0, 0.5, [
      [-9999, 1, 1, 1],
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [1, 1, 1.2, 1.6],
    ]);
    // Coarse: 2° over lon 0..4, lat 0..4
    const global = writeGrid('global', 0, 0, 2, [
      [1.5, 1.5],
      [1.5, 1.5],
    ]);
    const common = {
      soilProperty: 'BulDfine',
      dataset_status: IngestionStatus.PUBLISHED,
      visibility: 'public' as const,
      layerFields: { min_depth: 0, max_depth: 30 },
    };
    return {
      national: await addRasterData(national, { ...common, dataset: 'national-bd' }),
      global: await addRasterData(global, { ...common, dataset: 'global-bd' }),
    };
  };

  /** A staged File with one row per geometry (WKT), all 10–20 cm unless given. Returns its id. */
  const addStagedFile = async (rows: { id: number; wkt: string; depth?: [number, number] }[]): Promise<string> => {
    const dataSource = await getDataSource();
    const file = await addFile('samples.csv');
    const table = `${process.env.POSTGRES_SCHEMA}.${getRawTableName(file.id)}`;
    await dataSource.query(
      `CREATE TABLE ${table} (record_id int PRIMARY KEY, geometry geometry(Geometry, 4326), upper int, lower int, sodexc text)`,
    );
    for (const { id, wkt, depth = [10, 20] } of rows) {
      await dataSource.query(`INSERT INTO ${table} VALUES ($1, ST_GeomFromText($2, 4326), $3, $4, '1')`, [id, wkt, depth[0], depth[1]]);
    }
    return file.id;
  };

  const config = (formula: string = 'x / {soil_properties:BulDfine}'): DataCleaningConfig => ({
    metadata_cols: { min_depth: 'upper', max_depth: 'lower' },
    property_cols: {
      sodexc: {
        property_id: 'sodexc',
        property_code: 'Sodexc',
        conversion_formula: formula,
        conversion_type: UnitConversionType.CONDITIONAL,
      },
    },
  });

  const referenceRows = async (fileId: string) => {
    const dataSource = await getDataSource();
    const rows: { record_id: string; property: string; value: string; raster_layer_id: string }[] = await dataSource.query(
      `SELECT * FROM ${process.env.POSTGRES_SCHEMA}.${getReferenceTableName(fileId)} ORDER BY record_id`,
    );
    return Object.fromEntries(
      rows.map(r => [Number(r.record_id), { property: r.property, value: Number(r.value), rasterLayerId: r.raster_layer_id }]),
    );
  };

  it('samples points and polygons from the finest map, falling back to the coarser one in its gaps and past its edge', async () => {
    const { national, global } = await addMaps();
    const fileId = await addStagedFile([
      { id: 1, wkt: 'POINT(1.25 0.25)' }, // national 1.2
      { id: 2, wkt: 'POINT(0.25 1.75)' }, // national has no data here
      { id: 3, wkt: 'POINT(3 3)' }, // outside the national map
      { id: 4, wkt: 'POLYGON((1.05 0.05, 1.95 0.05, 1.95 0.45, 1.05 0.45, 1.05 0.05))' }, // touches 1.2 and 1.6
      { id: 5, wkt: 'POINT(1.25 0.25)', depth: [0, 5] }, // no map of 0–5 cm
    ]);

    await sampleReferenceValues(await getEntityManager(), fileId, config());

    const sampled = await referenceRows(fileId);
    expect(Object.keys(sampled).map(Number)).toEqual([1, 2, 3, 4]);
    expect(sampled[1]).toEqual({ property: 'BulDfine', value: expect.closeTo(1.2, 5), rasterLayerId: national.id });
    expect(sampled[2]).toEqual({ property: 'BulDfine', value: expect.closeTo(1.5, 5), rasterLayerId: global.id });
    expect(sampled[3]).toEqual({ property: 'BulDfine', value: expect.closeTo(1.5, 5), rasterLayerId: global.id });
    expect(sampled[4]).toEqual({ property: 'BulDfine', value: expect.closeTo(1.4, 5), rasterLayerId: national.id });
  });

  it('leaves an empty reference table when nothing is needed, and starts from an empty one on every run', async () => {
    await addMaps();
    const fileId = await addStagedFile([{ id: 1, wkt: 'POINT(1.25 0.25)' }]);
    const em = await getEntityManager();

    await sampleReferenceValues(em, fileId, config());
    expect(Object.keys(await referenceRows(fileId))).toHaveLength(1);

    await sampleReferenceValues(em, fileId, config('x * 10'));
    expect(await referenceRows(fileId)).toEqual({});
  });

  it('skips a map whose File cannot be read, so the next one is used', async () => {
    const { national, global } = await addMaps();
    const fileId = await addStagedFile([{ id: 1, wkt: 'POINT(1.25 0.25)' }]);
    const dataSource = await getDataSource();
    await dataSource.query(`UPDATE files SET file_path = 'missing/national.tif' WHERE id = $1`, [national.file_id]);

    await sampleReferenceValues(await getEntityManager(), fileId, config());

    expect((await referenceRows(fileId))[1]!.rasterLayerId).toBe(global.id);
  });
});
