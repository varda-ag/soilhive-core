import { describe, it, expect, beforeAll, afterEach, jest } from '@jest/globals';
import * as path from 'path';
import * as fs from 'fs';
import { GeoFileWriter } from '../../../src/jobs/soil-export/GeoFileWriter';
import { EXPORT_SCHEMA, VectorFileFormat, soilSampleToExportRecord } from '../../../src/jobs/soil-export/types';
import { SoilDataSample } from '../../../src/interfaces/SoilDataSample';
import { GISDataType } from '../../../src/types/data';
import { GdalCLI } from '../../../src/utils/GdalCLI';
import { workerOutputDir } from '../../assets';

const TEST_OUTPUT_DIR = workerOutputDir('geo-file-writer');

function makeSample(overrides: Partial<SoilDataSample> = {}): SoilDataSample {
  return {
    id: 'test-id-1',
    dataset_id: 'dataset-1',
    dataset_name: 'Test Dataset',
    gis_datatype: GISDataType.POINT,
    soil_property: 'Aluminum',
    property_acronym: 'Al',
    property_name: 'Aluminum',
    standard_unit: 'mg/kg',
    value: 42.5,
    value_label: null,
    geometry: { type: 'Point', coordinates: [-124.1303482, 40.4684982] },
    license_name: 'CC-BY-4.0',
    sampling_date: '2023-01-15',
    min_depth: 0,
    max_depth: 30,
    depth_range: { min_depth: 0, max_depth: 30 },
    resolution_m: null,
    reference_period_start: null,
    reference_period_stop: null,
    // horizon: 'A',
    sample_pretreatment: 'air-dried',
    technique: 'ICP-OES',
    laboratory_method: null,
    extractant_concentration: '0.01M',
    extraction_ratio: '1:10',
    extraction_base: 'water',
    measurement_procedure: null,
    limit_of_detection: '0.1',
    cursor: 'cursor-1',
    ...overrides,
  };
}

function stripQuotes(s: string): string {
  return s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

/**
 * For single-file formats (XLSX, GPKG, SHP) the output is one file.
 * For multi-file formats (CSV, GeoJSON) each property gets its own file.
 * This helper returns the path ogr2ogr/ogrinfo should open for verification.
 */
function getVerificationPath(format: VectorFileFormat, propertyAcronym: string): string {
  switch (format) {
    case VectorFileFormat.CSV:
      return path.join(TEST_OUTPUT_DIR, `${propertyAcronym}.csv`);
    case VectorFileFormat.GEOJSON:
      return path.join(TEST_OUTPUT_DIR, `${propertyAcronym}.geojson`);
    case VectorFileFormat.XLSX:
      return path.join(TEST_OUTPUT_DIR, 'export.xlsx');
    case VectorFileFormat.GPKG:
      return path.join(TEST_OUTPUT_DIR, 'export.gpkg');
    case VectorFileFormat.SHP:
      return path.join(TEST_OUTPUT_DIR, `${propertyAcronym}.shp`);
  }
}

/**
 * Convert the output file (or layer within it) to a temp CSV and return rows.
 * For single-file formats with multiple layers, pass propertyAcronym to select the layer.
 */
async function readLayerRows(
  format: VectorFileFormat,
  propertyAcronym: string,
): Promise<{ rows: Record<string, string>[]; fieldNames: string[] }> {
  const filePath = getVerificationPath(format, propertyAcronym);
  const csvPath = path.join(TEST_OUTPUT_DIR, `_verify_${propertyAcronym}_${format}.csv`);

  const isSpatial = !TABULAR_FORMATS.includes(format);
  const args = ['-f', 'CSV'];
  if (isSpatial) args.push('-lco', 'GEOMETRY=AS_WKT');
  args.push(csvPath, filePath);
  if (format === VectorFileFormat.GPKG || format === VectorFileFormat.XLSX) {
    args.push(propertyAcronym);
  }
  await GdalCLI.ogr2ogr(args);

  const csv = fs.readFileSync(csvPath, 'utf-8').trim();
  fs.unlinkSync(csvPath);

  const lines = csv.split('\n');
  const fieldNames = lines[0].split(',').map(h => stripQuotes(h.trim()));
  const rows = lines.slice(1).map(line => {
    const cols = line.split(',');
    return Object.fromEntries(fieldNames.map((h, i) => [h, stripQuotes((cols[i] ?? '').trim())]));
  });

  return { rows, fieldNames };
}

const ALL_FORMATS: VectorFileFormat[] = [
  VectorFileFormat.CSV,
  VectorFileFormat.XLSX,
  VectorFileFormat.GPKG,
  VectorFileFormat.SHP,
  VectorFileFormat.GEOJSON,
];
const SPATIAL_FORMATS: VectorFileFormat[] = [VectorFileFormat.GPKG, VectorFileFormat.SHP, VectorFileFormat.GEOJSON];
const TABULAR_FORMATS: VectorFileFormat[] = [VectorFileFormat.CSV, VectorFileFormat.XLSX];

/**
 * Ends a writer's write phase the way the export job does.
 *
 * Batches alone do not produce the output file for every format: XLSX stages to an intermediate
 * GPKG and only becomes a workbook in `finalize` (ADR 0035), so a test that reads export.xlsx
 * straight after `closeFile` would find nothing. A no-op for the formats that write direct.
 */
async function finishWriting(writer: GeoFileWriter): Promise<void> {
  await writer.finalize();
  await writer.dispose();
}

describe('GeoFileWriter', () => {
  beforeAll(() => {
    fs.mkdirSync(TEST_OUTPUT_DIR, { recursive: true });
  });

  // Clean output dir between tests to avoid cross-format interference
  // Note: if you want to inspect output files, comment out afterEach
  afterEach(() => {
    fs.readdirSync(TEST_OUTPUT_DIR).forEach((file: any) => fs.rmSync(path.join(TEST_OUTPUT_DIR, file), { recursive: true }));
  });

  describe('single property across two batches', () => {
    it.each(ALL_FORMATS)('%s: should write 2 records then append 2 more resulting in 4 records total', async format => {
      const writer = new GeoFileWriter(format);

      // --- Batch 1: write 2 records ---
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      for (const sample of [
        makeSample({ id: '1', value: 10.1, cursor: 'cursor-1' }),
        makeSample({ id: '2', value: 20.2, cursor: 'cursor-2' }),
      ]) {
        await writer.writeRecord(soilSampleToExportRecord(sample));
      }
      await writer.closeFile();

      // --- Batch 2: append 2 more records ---
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      for (const sample of [
        makeSample({ id: '3', value: 30.3, cursor: 'cursor-3' }),
        makeSample({ id: '4', value: 40.4, cursor: 'cursor-4' }),
      ]) {
        await writer.writeRecord(soilSampleToExportRecord(sample));
      }
      await writer.closeFile();
      await finishWriting(writer);

      // --- Verify ---
      const { rows } = await readLayerRows(format, 'Al');

      expect(rows).toHaveLength(4);

      const values = rows.map(r => parseFloat(r['value']));
      expect(values).toEqual(expect.arrayContaining([10.1, 20.2, 30.3, 40.4]));
    });
  });

  describe('two properties across two batches', () => {
    it.each(ALL_FORMATS)('%s: should write Al and Ca records to separate layers/sheets/files without cross-contamination', async format => {
      const writer = new GeoFileWriter(format);

      // --- Batch 1: mixed Al and Ca records ---
      await writer.openFile(TEST_OUTPUT_DIR);

      await writer.setProperty('Al');
      for (const sample of [
        makeSample({ id: '1', soil_property: 'Aluminum', property_acronym: 'Al', value: 10.1, cursor: 'cursor-1' }),
        makeSample({ id: '2', soil_property: 'Aluminum', property_acronym: 'Al', value: 20.2, cursor: 'cursor-2' }),
      ]) {
        await writer.writeRecord(soilSampleToExportRecord(sample));
      }

      await writer.setProperty('Ca');
      for (const sample of [
        makeSample({ id: '3', soil_property: 'Calcium', property_acronym: 'Ca', value: 55.5, cursor: 'cursor-3' }),
        makeSample({ id: '4', soil_property: 'Calcium', property_acronym: 'Ca', value: 66.6, cursor: 'cursor-4' }),
      ]) {
        await writer.writeRecord(soilSampleToExportRecord(sample));
      }

      await writer.closeFile();

      // --- Batch 2: append to both properties ---
      await writer.openFile(TEST_OUTPUT_DIR);

      await writer.setProperty('Al');
      await writer.writeRecord(
        soilSampleToExportRecord(
          makeSample({ id: '5', soil_property: 'Aluminum', property_acronym: 'Al', value: 30.3, cursor: 'cursor-5' }),
        ),
      );

      await writer.setProperty('Ca');
      await writer.writeRecord(
        soilSampleToExportRecord(
          makeSample({ id: '6', soil_property: 'Calcium', property_acronym: 'Ca', value: 77.7, cursor: 'cursor-6' }),
        ),
      );

      await writer.closeFile();
      await finishWriting(writer);

      // --- Verify Al ---
      const { rows: alRows } = await readLayerRows(format, 'Al');

      expect(alRows).toHaveLength(3);
      const alValues = alRows.map(r => parseFloat(r['value']));
      expect(alValues).toEqual(expect.arrayContaining([10.1, 20.2, 30.3]));

      // --- Verify Ca ---
      const { rows: caRows } = await readLayerRows(format, 'Ca');

      expect(caRows).toHaveLength(3);
      const caValues = caRows.map(r => parseFloat(r['value']));
      expect(caValues).toEqual(expect.arrayContaining([55.5, 66.6, 77.7]));

      // --- Verify no cross-contamination ---
      expect(alValues).not.toEqual(expect.arrayContaining([55.5, 66.6, 77.7]));
      expect(caValues).not.toEqual(expect.arrayContaining([10.1, 20.2, 30.3]));
    });
  });

  describe('class labels across batches', () => {
    // Column types are inferred from each batch's values and fixed by the batch that creates the
    // layer; a first batch with no labelled value must not make value_label anything but text.
    it.each(ALL_FORMATS)('%s: keeps labels that only appear after an all-null first batch', async format => {
      const writer = new GeoFileWriter(format);
      const texture = (id: string, value: number, value_label: string | null) =>
        soilSampleToExportRecord(makeSample({ id, value, value_label, soil_property: 'Texture', property_acronym: 'Tex' }));

      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Tex');
      await writer.writeRecord(texture('1', 13, null));
      await writer.closeFile();

      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Tex');
      await writer.writeRecord(texture('2', 8, 'Silty Loam'));
      await writer.closeFile();
      await finishWriting(writer);

      const { rows } = await readLayerRows(format, 'Tex');
      const labelColumn = format === VectorFileFormat.SHP ? 'val_label' : 'value_label';
      expect(rows.map(r => [parseFloat(r['value']), r[labelColumn]])).toEqual(
        expect.arrayContaining([
          [13, ''],
          [8, 'Silty Loam'],
        ]),
      );
    });
  });

  describe('precondition: setProperty required before writeRecord', () => {
    it('should throw if writeRecord is called without a prior setProperty', async () => {
      const writer = new GeoFileWriter(VectorFileFormat.CSV);
      await writer.openFile(TEST_OUTPUT_DIR);
      await expect(writer.writeRecord(soilSampleToExportRecord(makeSample()))).rejects.toThrow(
        'GeoFileWriter: No active layer. Call setProperty() first.',
      );
    });
  });

  describe('empty batch', () => {
    it('should not create any output files when a property has no records', async () => {
      const writer = new GeoFileWriter(VectorFileFormat.CSV);
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      await writer.closeFile();
      expect(fs.readdirSync(TEST_OUTPUT_DIR)).toHaveLength(0);
    });
  });

  describe('target_crs reprojection', () => {
    it('writes output in EPSG:4326 by default (no target_crs)', async () => {
      const writer = new GeoFileWriter(VectorFileFormat.GEOJSON);
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      await writer.writeRecord(soilSampleToExportRecord(makeSample({ id: '1' })));
      await writer.closeFile();

      const info = await GdalCLI.ogrinfo(path.join(TEST_OUTPUT_DIR, 'Al.geojson'));
      expect(info.layers[0]?.epsg).toBe(4326);
    });

    it('reprojects spatial output to the requested target_crs', async () => {
      const writer = new GeoFileWriter(VectorFileFormat.GEOJSON, 3857);
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      // Source sample is (-124.1303482, 40.4684982) in EPSG:4326 — a real reprojection to Web
      // Mercator must land in the millions of metres, not stay as small lon/lat-shaped numbers.
      await writer.writeRecord(soilSampleToExportRecord(makeSample({ id: '1' })));
      await writer.closeFile();

      const outputPath = path.join(TEST_OUTPUT_DIR, 'Al.geojson');
      const info = await GdalCLI.ogrinfo(outputPath);
      expect(info.layers[0]?.epsg).toBe(3857);

      const geojson = JSON.parse(fs.readFileSync(outputPath, 'utf-8'));
      const [x, y] = geojson.features[0].geometry.coordinates;
      expect(Math.abs(x)).toBeGreaterThan(1_000_000);
      expect(Math.abs(y)).toBeGreaterThan(1_000_000);
    });

    it('passes -s_srs/-t_srs to ogr2ogr instead of -a_srs when target_crs is set', async () => {
      const ogr2ogr = jest.spyOn(GdalCLI, 'ogr2ogr');
      const writer = new GeoFileWriter(VectorFileFormat.GEOJSON, 3857);
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      await writer.writeRecord(soilSampleToExportRecord(makeSample({ id: '1' })));
      await writer.closeFile();

      const args = ogr2ogr.mock.calls[0]![0];
      expect(args).toEqual(expect.arrayContaining(['-s_srs', 'EPSG:4326', '-t_srs', 'EPSG:3857']));
      expect(args).not.toContain('-a_srs');
      ogr2ogr.mockRestore();
    });
  });

  describe('XLSX staging', () => {
    // The regression these guard: XLSX used to be appended to directly, once per property per
    // batch. GDAL's XLSX driver rebuilds the whole workbook in memory on every open, so the cost
    // was quadratic and a large export OOM-killed the pod. ADR 0035.
    it('never touches the workbook during the batch loop, and builds it exactly once in finalize', async () => {
      const ogr2ogr = jest.spyOn(GdalCLI, 'ogr2ogr');
      const writer = new GeoFileWriter(VectorFileFormat.XLSX);

      for (const id of ['1', '2', '3']) {
        await writer.openFile(TEST_OUTPUT_DIR);
        await writer.setProperty('Al');
        await writer.writeRecord(soilSampleToExportRecord(makeSample({ id })));
        await writer.closeFile();
      }

      const batchArgs = ogr2ogr.mock.calls.map(c => c[0]);
      expect(batchArgs).toHaveLength(3);
      batchArgs.forEach(args => {
        expect(args).toEqual(expect.arrayContaining(['-f', 'GPKG']));
        // Without this the staging write fails outright: the tabular schema carries geometry as a
        // WKT string field called `geom`, which collides with GPKG's own geometry field.
        expect(args).toEqual(expect.arrayContaining(['-nlt', 'NONE']));
        expect(args.some(a => a.endsWith('.xlsx'))).toBe(false);
      });
      // Nothing is written where the export is assembled until the conversion runs.
      expect(fs.existsSync(path.join(TEST_OUTPUT_DIR, 'export.xlsx'))).toBe(false);

      await writer.finalize();

      const finalArgs = ogr2ogr.mock.calls.at(-1)![0];
      expect(ogr2ogr.mock.calls).toHaveLength(4);
      expect(finalArgs).toEqual(expect.arrayContaining(['-f', 'XLSX']));
      expect(finalArgs).not.toContain('-update');
      expect(finalArgs).not.toContain('-append');

      ogr2ogr.mockRestore();
      await writer.dispose();
    });

    it('keeps the staging file out of the directory that becomes the Export Bundle', async () => {
      // mergeGPKG globs this directory for stray .gpkg files and treats each as a raster, and the
      // whole directory is zipped for the user — so a staging file left here corrupts one or both.
      const writer = new GeoFileWriter(VectorFileFormat.XLSX);
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      await writer.writeRecord(soilSampleToExportRecord(makeSample({ id: '1' })));
      await writer.closeFile();

      expect(fs.readdirSync(TEST_OUTPUT_DIR).filter(f => f.endsWith('.gpkg'))).toEqual([]);

      await finishWriting(writer);
      expect(fs.readdirSync(TEST_OUTPUT_DIR).filter(f => f.endsWith('.gpkg'))).toEqual([]);
      expect(fs.existsSync(path.join(TEST_OUTPUT_DIR, 'export.xlsx'))).toBe(true);
    });

    it('writes no output file at all when nothing matched', async () => {
      const writer = new GeoFileWriter(VectorFileFormat.XLSX);
      await writer.openFile(TEST_OUTPUT_DIR);
      await finishWriting(writer);

      expect(fs.existsSync(path.join(TEST_OUTPUT_DIR, 'export.xlsx'))).toBe(false);
    });

    it('caps sheet names at 31 characters, unique case-insensitively, stable across batches', async () => {
      // The first three share their first 31 characters; Excel treats pH and PH as the same sheet.
      const keys = [
        'Organic_carbon_content_in_fine_earth_fraction',
        'Organic_carbon_content_in_fine_earth_fraction_total',
        'Organic_carbon_content_in_fine_e',
        'pH',
        'PH',
      ];
      const writer = new GeoFileWriter(VectorFileFormat.XLSX);
      for (const id of ['1', '2']) {
        await writer.openFile(TEST_OUTPUT_DIR);
        for (const key of keys) {
          await writer.setProperty(key);
          await writer.writeRecord(soilSampleToExportRecord(makeSample({ id })));
        }
        await writer.closeFile();
      }
      await finishWriting(writer);

      const { layers } = await GdalCLI.ogrinfo(path.join(TEST_OUTPUT_DIR, 'export.xlsx'));
      expect(layers.map(l => l.name)).toEqual([
        'Organic_carbon_content_in_fine_',
        'Organic_carbon_content_in_fin_2',
        'Organic_carbon_content_in_fin_3',
        'pH',
        'PH_2',
      ]);
      layers.forEach(l => expect(l.featureCount).toBe(2));
    });

    // target_crs and XLSX are individually covered and were never exercised together, and the args
    // they produce contradict each other: `-nlt NONE` declares the staging layer to have no
    // geometry, and `-s_srs`/`-t_srs` then ask GDAL to reproject it. GDAL accepts the pair without
    // complaint, so the two tests are here to pin what it actually does rather than to assert a
    // remedy: the export still succeeds, and the requested CRS has no effect on anything.
    it('survives target_crs, which asks the staging layer declared -nlt NONE to be reprojected', async () => {
      const writer = new GeoFileWriter(VectorFileFormat.XLSX, 3857);
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      await writer.writeRecord(soilSampleToExportRecord(makeSample({ id: '1' })));
      await writer.closeFile();
      await finishWriting(writer);

      expect(fs.existsSync(path.join(TEST_OUTPUT_DIR, 'export.xlsx'))).toBe(true);
      const { rows, fieldNames } = await readLayerRows(VectorFileFormat.XLSX, 'Al');
      expect(fieldNames).toContain('geom');
      expect(rows).toHaveLength(1);
    });

    it('leaves the geom text column unprojected, target_crs or not', async () => {
      // A tabular format carries its geometry as a WKT string in a `geom` field, which is data to
      // GDAL and not geometry - so -t_srs cannot reach it. The coordinates stay as written, in
      // EPSG:4326, and a caller who asked for 3857 is not told the request was dropped. That is
      // the behaviour worth knowing about: if reprojecting the WKT is ever made to work, this
      // fails, which is the point.
      const writer = new GeoFileWriter(VectorFileFormat.XLSX, 3857);
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      await writer.writeRecord(soilSampleToExportRecord(makeSample({ id: '1' })));
      await writer.closeFile();
      await finishWriting(writer);

      const { rows } = await readLayerRows(VectorFileFormat.XLSX, 'Al');
      // Web Mercator would put this sample in the millions of metres; it is still lon/lat.
      expect(rows[0]['geom']).toMatch(/POINT \(-124\.1303482 40\.4684982\)/);
    });
  });

  describe('geometry in spatial formats', () => {
    it.each(SPATIAL_FORMATS)('%s: should write Point geometry with correct coordinates', async format => {
      const writer = new GeoFileWriter(format);
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      await writer.writeRecord(soilSampleToExportRecord(makeSample({ id: '1' })));
      await writer.closeFile();

      const { rows } = await readLayerRows(format, 'Al');
      expect(rows).toHaveLength(1);
      // ogr2ogr emits geometry as WKT when converting to CSV (-lco GEOMETRY=AS_WKT).
      // The column name varies by source format (e.g. 'WKT' for SHP/GeoJSON, 'geom' for GPKG),
      // so we locate the geometry value by searching for the POINT prefix.
      const wkt = Object.values(rows[0]).find(v => v.startsWith('POINT'));
      expect(wkt).toMatch(/POINT \(-124\.1303482 40\.4684982\)/);
    });
  });

  describe('geom as text column in tabular formats', () => {
    it.each(TABULAR_FORMATS)('%s: should include geom as a WKT text column', async format => {
      const writer = new GeoFileWriter(format);
      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      await writer.writeRecord(soilSampleToExportRecord(makeSample({ id: '1' })));
      await writer.closeFile();
      await finishWriting(writer);

      const { rows, fieldNames } = await readLayerRows(format, 'Al');
      expect(fieldNames).toContain('geom');
      expect(rows[0]['geom']).toMatch(/POINT \(-124\.1303482 40\.4684982\)/);
      // tabular formats have null geometry — no WKT geometry column from ogr2ogr
      expect(fieldNames).not.toContain('WKT');
    });
  });

  describe('all EXPORT_SCHEMA fields present in output', () => {
    it.each(ALL_FORMATS)('%s: should emit all schema field names and round-trip values correctly', async format => {
      const isTabular = TABULAR_FORMATS.includes(format);
      const writer = new GeoFileWriter(format);
      // laboratory_method is null in the default sample factory
      const sample = makeSample({ id: '1' });

      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty('Al');
      await writer.writeRecord(soilSampleToExportRecord(sample));
      await writer.closeFile();
      await finishWriting(writer);

      const { rows, fieldNames } = await readLayerRows(format, 'Al');

      EXPORT_SCHEMA.forEach(field => {
        if (field.key === 'geom' && !isTabular) return; // geometry in spatial formats, not a property column
        const name = format === VectorFileFormat.SHP ? field.title_truncated : field.title;
        expect(fieldNames).toContain(name);
      });

      const nameFor = (title: string, truncated: string) => (format === VectorFileFormat.SHP ? truncated : title);

      expect(rows[0][nameFor('dataset_name', 'dataset')]).toBe('Test Dataset');
      expect(parseFloat(rows[0][nameFor('value', 'value')])).toBeCloseTo(42.5);
      // null fields come back as empty string after the CSV round-trip
      expect(rows[0][nameFor('laboratory_method', 'lab_method')]).toBe('');
    });
  });

  describe('ESRI Shapefile field name truncation', () => {
    it('should use truncated field names for SHP format to comply with 10-character limit', async () => {
      const format = VectorFileFormat.SHP;
      const writer = new GeoFileWriter(format);
      const property = 'Al';

      await writer.openFile(TEST_OUTPUT_DIR);
      await writer.setProperty(property);

      const sample = makeSample({ id: '1', property_acronym: property });
      await writer.writeRecord(soilSampleToExportRecord(sample));
      await writer.closeFile();

      const { fieldNames } = await readLayerRows(format, property);

      EXPORT_SCHEMA.forEach(field => {
        // 'geom' is handled as geometry, not a field, in SHP
        if (field.key !== 'geom') {
          expect(fieldNames).toContain(field.title_truncated);
          if (field.title !== field.title_truncated) {
            expect(fieldNames).not.toContain(field.title);
          }
        }
      });
    });
  });
});
