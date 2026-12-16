import { describe, it, expect, beforeAll } from '@jest/globals';
import { execFileSync } from 'child_process';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { cellCentres, pickImage, RASTER_TILE_CELLS, RasterTileSource, sampleRasterTile } from '../../src/data-layer/RasterTiles';
import { TileAddress } from '../../src/data-layer/MapTiles';

const ASSETS = path.join(__dirname, '../assets/raster');
// EPSG:4326, 0.00208° pixels, nodata 255, with overviews
const GEOGRAPHIC = path.join(ASSETS, 'sol_ph.h2o_usda.4c1a2a_m_250m_b0..0cm_1950..2017_v0.2_250.tif');
const GEOGRAPHIC_BBOX: [number, number, number, number] = [-81.1625158, -34.0153972, -80.4645993, -33.4299807];
// In the one patch of the raster that is not nodata
const ON_DATA: [number, number] = [-80.79, -33.77];

/** The tile holding a point at a zoom. */
const tileOf = ([lon, lat]: [number, number], z: number): TileAddress => {
  const tiles = 2 ** z;
  const latitude = (lat * Math.PI) / 180;
  return {
    z,
    x: Math.floor(((lon + 180) / 360) * tiles),
    y: Math.floor(((1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2) * tiles),
  };
};

/**
 * What GDAL reads at each point, as the oracle: null for nodata or outside the raster. One process
 * reads every point from stdin; one process per point made each test take over a minute.
 */
const gdalValuesAt = (file: string, points: [number, number][], band: number, overview?: number): (number | null)[] => {
  const overviewArgs = overview ? ['-overview', String(overview)] : [];
  const out = execFileSync('gdallocationinfo', ['-valonly', '-wgs84', '-b', String(band), ...overviewArgs, file], {
    input: points.map(([lon, lat]) => `${lon} ${lat}`).join('\n') + '\n',
  }).toString();
  // One line per point, empty outside the raster
  return out
    .split('\n')
    .slice(0, points.length)
    .map(line => (line.trim() === '' || Number(line) === 255 ? null : Number(line)));
};

const source = (filePath: string, bbox: [number, number, number, number], wkt: string | null = null): RasterTileSource => ({
  filePath,
  wkt,
  band: 1,
  nodataValue: 255,
  bbox,
});

/** Every cell's value against GDAL's at the cell centre, in the full image or the given overview (1 = first). */
const expectGdalValues = async (file: string, tileSource: RasterTileSource, tile: TileAddress, overview?: number) => {
  const sample = await sampleRasterTile(tileSource, tile);
  const centres = cellCentres(tile);
  const expected = gdalValuesAt(file, centres, tileSource.band, overview);
  expect(centres.map((_, i) => sample?.[i] ?? null)).toEqual(expected);
  expect(expected.filter(value => value !== null).length).toBeGreaterThan(10);
};

describe('cellCentres', () => {
  it('gives 64×64 cell centres, north-west first, row by row', () => {
    const centres = cellCentres({ z: 0, x: 0, y: 0 });

    expect(centres).toHaveLength(RASTER_TILE_CELLS * RASTER_TILE_CELLS);
    expect(centres[0]![0]).toBeCloseTo(-180 + 360 / 128, 9);
    expect(centres[1]![0]).toBeCloseTo(-180 + (3 * 360) / 128, 9);
    expect(centres[0]![1]).toBeGreaterThan(centres[RASTER_TILE_CELLS]![1]);
  });
});

describe('pickImage', () => {
  // Resolutions of the full image, then of each overview, finest first
  const resolutions = [1, 2, 4, 8];

  it('takes the coarsest image no coarser than the cell', () => {
    expect(pickImage(resolutions, 5)).toBe(2);
    expect(pickImage(resolutions, 8)).toBe(3);
    expect(pickImage(resolutions, 100)).toBe(3);
  });

  it('takes the full image when the cell is finer than every image', () => {
    expect(pickImage(resolutions, 0.5)).toBe(0);
  });
});

describe('sampleRasterTile', () => {
  it('reads an EPSG:4326 raster at the cell centres, as GDAL does', async () => {
    // Cells finer than the pixels: the full image is read
    const tile = tileOf(ON_DATA, 13);

    await expectGdalValues(GEOGRAPHIC, source(GEOGRAPHIC, GEOGRAPHIC_BBOX), tile);
  });

  it('drops nodata and the cells outside the raster', async () => {
    // Wider than the raster
    const sample = await sampleRasterTile(source(GEOGRAPHIC, GEOGRAPHIC_BBOX), tileOf(ON_DATA, 8));

    expect(sample).not.toBeNull();
    expect(sample!.some(value => value === null)).toBe(true);
    expect(sample!.some(value => value !== null)).toBe(true);
    expect(sample!.every(value => value !== 255)).toBe(true);
  });

  it('reads an overview at a low zoom', async () => {
    // One tile holds the whole raster: 64 cells across ~0.7° are coarser than every overview but the last
    const sample = await sampleRasterTile(source(GEOGRAPHIC, GEOGRAPHIC_BBOX), tileOf(ON_DATA, 6));

    expect(sample!.filter(value => value !== null).length).toBeGreaterThan(0);
  });

  it('is null for a tile outside the bbox, without opening the file', async () => {
    expect(await sampleRasterTile(source('/no/such/file.tif', GEOGRAPHIC_BBOX), tileOf([10, 45], 8))).toBeNull();
  });

  describe('a projected raster', () => {
    let projected: string;
    let wkt: string;
    let bbox: [number, number, number, number];

    beforeAll(() => {
      projected = path.join(mkdtempSync(path.join(tmpdir(), 'raster-tiles-')), 'ph_3035.tif');
      execFileSync('gdalwarp', ['-q', '-t_srs', 'EPSG:3035', '-tr', '200', '200', '-of', 'COG', GEOGRAPHIC, projected]);
      wkt = execFileSync('gdalsrsinfo', ['-o', 'wkt2', projected]).toString().trim();
      const info = JSON.parse(execFileSync('gdalinfo', ['-json', projected]).toString());
      const ring: [number, number][] = info.wgs84Extent.coordinates[0];
      bbox = [
        Math.min(...ring.map(([x]) => x)),
        Math.min(...ring.map(([, y]) => y)),
        Math.max(...ring.map(([x]) => x)),
        Math.max(...ring.map(([, y]) => y)),
      ];
    });

    it('reads an EPSG:3035 raster at the cell centres, as GDAL does', async () => {
      await expectGdalValues(projected, source(projected, bbox, wkt), tileOf(ON_DATA, 13));
    });
  });

  describe('a COG with an internal mask', () => {
    let masked: string;
    let twoBands: string;

    beforeAll(() => {
      const dir = mkdtempSync(path.join(tmpdir(), 'raster-tiles-'));
      masked = path.join(dir, 'ph_masked.tif');
      execFileSync('gdal_translate', ['-q', '-of', 'COG', '-mask', '1', GEOGRAPHIC, masked]);
      // Band 1 is half the pH values, so a read of the wrong band shows
      const halved = path.join(dir, 'ph_halved.tif');
      execFileSync('gdal_translate', ['-q', '-scale', '0', '255', '0', '127', GEOGRAPHIC, halved]);
      const stacked = path.join(dir, 'ph_stacked.vrt');
      execFileSync('gdalbuildvrt', ['-q', '-separate', stacked, halved, GEOGRAPHIC]);
      twoBands = path.join(dir, 'ph_two_bands.tif');
      execFileSync('gdal_translate', ['-q', '-of', 'COG', '-a_nodata', '255', '-mask', '1', stacked, twoBands]);
    });

    it('reads the band, not the mask, from an overview', async () => {
      // 64 cells across a z=10 tile are coarser than the first overview, finer than the second
      await expectGdalValues(masked, source(masked, GEOGRAPHIC_BBOX), tileOf(ON_DATA, 10), 1);
    });

    it('reads the band, not the mask, from the full image', async () => {
      // 64 cells across a z=11 tile are coarser than the full image, finer than every overview
      await expectGdalValues(masked, source(masked, GEOGRAPHIC_BBOX), tileOf(ON_DATA, 11));
    });

    it('reads band 2 of a 2-band COG', async () => {
      await expectGdalValues(twoBands, { ...source(twoBands, GEOGRAPHIC_BBOX), band: 2 }, tileOf(ON_DATA, 11));
    });
  });
});
