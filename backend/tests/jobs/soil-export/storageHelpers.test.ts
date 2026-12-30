import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { randomUUID } from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import { writeArrayBuffer } from 'geotiff';
import { generateDownloadPath, isDownloadPath, mergeGPKG } from '../../../src/jobs/soil-export/storageHelpers';
import { GdalCLI } from '../../../src/utils/GdalCLI';
import { workerOutputDir } from '../../assets';

const TEST_OUTPUT_DIR = workerOutputDir('storageHelpers');

/** A 4×4 Float32 EPSG:4326 GeoTIFF filled with `value`. */
function writeSourceTiff(filePath: string, value: number): void {
  const size = 4;
  const ab = writeArrayBuffer(new Float32Array(size * size).fill(value), {
    height: size,
    width: size,
    SamplesPerPixel: 1,
    BitsPerSample: [32],
    SampleFormat: [3],
    GTModelTypeGeoKey: 2,
    GTRasterTypeGeoKey: 1,
    GeographicTypeGeoKey: 4326,
    GeogCitationGeoKey: 'WGS 84',
    ModelTiepoint: [0, 0, 0, 0, 1, 0],
    ModelPixelScale: [0.25, 0.25, 0],
  });
  fs.writeFileSync(filePath, Buffer.from(ab));
}

/** A per-layer GeoPackage as RasterFileWriter leaves it: one raster table, with Band Statistics. */
async function writeLayerGpkg(layerName: string, value: number): Promise<void> {
  const tifPath = path.join(TEST_OUTPUT_DIR, `${layerName}.src.tif`);
  writeSourceTiff(tifPath, value);
  const gpkgPath = path.join(TEST_OUTPUT_DIR, `${layerName}.gpkg`);
  await GdalCLI.translate(tifPath, gpkgPath, [
    '-of',
    'GPKG',
    '-co',
    `RASTER_TABLE=${layerName}`,
    '-co',
    'TILE_FORMAT=TIFF',
    '-ot',
    'Float32',
  ]);
  fs.unlinkSync(tifPath);
  await GdalCLI.editInPlace(gpkgPath, ['-stats']);
}

describe('mergeGPKG', () => {
  beforeEach(() => {
    fs.rmSync(TEST_OUTPUT_DIR, { recursive: true, force: true });
    fs.mkdirSync(TEST_OUTPUT_DIR, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(TEST_OUTPUT_DIR, { recursive: true, force: true });
  });

  it('leaves no .aux.xml sidecar behind when the layers carry Band Statistics', async () => {
    await writeLayerGpkg('layer_a', 5);
    await writeLayerGpkg('layer_b', 7);

    await mergeGPKG(TEST_OUTPUT_DIR);

    expect(fs.readdirSync(TEST_OUTPUT_DIR)).toEqual(['export.gpkg']);
  });

  it('keeps each layer as its own raster table, with its Band Statistics', async () => {
    await writeLayerGpkg('layer_a', 5);
    await writeLayerGpkg('layer_b', 7);

    await mergeGPKG(TEST_OUTPUT_DIR);

    const exportPath = path.join(TEST_OUTPUT_DIR, 'export.gpkg');
    for (const [table, value] of [
      ['layer_a', '5'],
      ['layer_b', '7'],
    ] as const) {
      const info = await GdalCLI.gdalinfo(`GPKG:${exportPath}:${table}`);
      const stats = info.bands?.[0]?.metadata?.[''];
      expect(stats?.['STATISTICS_MINIMUM']).toBe(value);
      expect(stats?.['STATISTICS_MAXIMUM']).toBe(value);
      expect(stats?.['STATISTICS_VALID_PERCENT']).toBe('100');
    }
    // gdalinfo itself must not have written a sidecar either
    expect(fs.readdirSync(TEST_OUTPUT_DIR)).toEqual(['export.gpkg']);
  });
});

describe('isDownloadPath', () => {
  it('takes the paths generateDownloadPath gives', () => {
    expect(isDownloadPath(generateDownloadPath(randomUUID()))).toBe(true);
  });

  it.each([
    'raw/soils.csv',
    '../exports/2026/12/2026-12-30_10-00-00_0b7a4a52-54a5-4a3e-9d0f-0d8a9c1b2e3f.zip',
    'exports/2026/12/../../raw/soils.zip',
    'exports/2026/12/2026-12-30_10-00-00_soils.zip',
    '',
  ])('refuses %j', storagePath => {
    expect(isDownloadPath(storagePath)).toBe(false);
  });
});
