import { describe, it, expect, afterAll, afterEach, jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GdalCLI, type Envelope } from '../../src/utils/GdalCLI';
import { log } from '../../src/utils/logger';
import { writableAsset } from '../assets';

const GEOJSON_OGRINFO = JSON.stringify({
  description: '/path/to/sample_point_0.geojson',
  driverShortName: 'GeoJSON',
  driverLongName: 'GeoJSON',
  layers: [
    {
      name: 'sample_point_0',
      metadata: {},
      geometryFields: [
        {
          name: '',
          type: 'Point',
          nullable: true,
          extent: [37.6871, -3.79168, 39.7114, -0.637193],
          coordinateSystem: {
            wkt: 'GEOGCRS["WGS 84",...]',
            projjson: {
              $schema: 'https://proj.org/schemas/v0.7/projjson.schema.json',
              type: 'GeographicCRS',
              name: 'WGS 84',
              id: { authority: 'EPSG', code: 4326 },
            },
            dataAxisToSRSAxisMapping: [2, 1],
          },
        },
      ],
      featureCount: 8,
      fields: [
        { name: 'metadata', type: 'String', subType: 'JSON', nullable: true, uniqueConstraint: false },
        { name: 'rawParameters', type: 'String', subType: 'JSON', nullable: true, uniqueConstraint: false },
      ],
    },
  ],
  metadata: {},
  domains: {},
  relationships: {},
});

const parseOgrInfo = (json: string) => (GdalCLI as any).parseOgrInfo(json);

describe('GdalCLI.parseOgrInfo', () => {
  describe('GeoJSON with Point geometry', () => {
    it('extracts driver', () => {
      expect(parseOgrInfo(GEOJSON_OGRINFO).driver).toBe('GeoJSON');
    });

    it('extracts geometry type from geometryFields[0].type', () => {
      expect(parseOgrInfo(GEOJSON_OGRINFO).layers[0].geometry).toBe('Point');
    });

    it('extracts EPSG from coordinateSystem.projjson.id', () => {
      expect(parseOgrInfo(GEOJSON_OGRINFO).layers[0].epsg).toBe(4326);
    });

    it('extracts feature count', () => {
      expect(parseOgrInfo(GEOJSON_OGRINFO).layers[0].featureCount).toBe(8);
    });

    it('extracts attribute fields', () => {
      expect(parseOgrInfo(GEOJSON_OGRINFO).layers[0].fields).toEqual([
        { name: 'metadata', type: 'String' },
        { name: 'rawParameters', type: 'String' },
      ]);
    });

    it('sets geomColumn to empty string for GeoJSON (unnamed geometry field)', () => {
      expect(parseOgrInfo(GEOJSON_OGRINFO).layers[0].geomColumn).toBe(null);
    });

    it('extracts the extent', () => {
      expect(parseOgrInfo(GEOJSON_OGRINFO).layers[0].extent).toEqual([37.6871, -3.79168, 39.7114, -0.637193]);
    });
  });

  it('takes the extent of the first geometry field that has one', () => {
    // A WKT CSV opened with GEOM_POSSIBLE_NAMES=*: every column is a candidate, only the parsed one has an extent
    const json = JSON.stringify({
      driverShortName: 'CSV',
      layers: [
        {
          name: 't',
          geometryFields: [
            { name: 'id', type: 'Geometry' },
            { name: '', type: 'Geometry', extent: [9.2, 45.1, 10.5, 46.0] },
          ],
          fields: [],
        },
      ],
    });
    expect(parseOgrInfo(json).layers[0].extent).toEqual([9.2, 45.1, 10.5, 46.0]);
  });

  describe('layer with no geometry', () => {
    it('defaults geometry to None when geometryFields is absent', () => {
      const json = JSON.stringify({
        driverShortName: 'CSV',
        layers: [{ name: 'table', featureCount: 3, fields: [] }],
      });
      expect(parseOgrInfo(json).layers[0].geometry).toBe('None');
    });

    it('defaults epsg to undefined when coordinateSystem is absent', () => {
      const json = JSON.stringify({
        driverShortName: 'CSV',
        layers: [{ name: 'table', featureCount: 3, fields: [] }],
      });
      expect(parseOgrInfo(json).layers[0].epsg).toBeUndefined();
    });

    it('defaults extent to null when geometryFields is absent', () => {
      const json = JSON.stringify({
        driverShortName: 'CSV',
        layers: [{ name: 'table', featureCount: 3, fields: [] }],
      });
      expect(parseOgrInfo(json).layers[0].extent).toBeNull();
    });
  });
});

describe('GdalCLI.ogrinfoCsv', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdalcli-csv-'));
  const csv = (name: string, lines: string[]): string => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    return file;
  };

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('scans only the column that holds geometry', async () => {
    const file = csv('wkt.csv', ['id,shape_txt,v', '1,"POINT (1 2)",a', '2,"POINT (3 4)",b']);
    const runSpy = jest.spyOn(GdalCLI as any, 'run');
    try {
      const { driver, layers } = await GdalCLI.ogrinfoCsv(file);
      expect(driver).toBe('CSV');
      expect(layers[0]).toMatchObject({ geomColumn: 'shape_txt', extent: [1, 2, 3, 4], featureCount: 2 });
      expect(layers[0]!.fields.map(f => f.name)).toEqual(['id', 'shape_txt', 'v']);
      expect(runSpy).toHaveBeenLastCalledWith('ogrinfo', expect.arrayContaining(['GEOM_POSSIBLE_NAMES=shape_txt']));
    } finally {
      runSpy.mockRestore();
    }
  });

  it('finds a geometry column whose first row is empty', async () => {
    const file = csv('wkt_empty_first.csv', ['id,shape_txt', '1,', '2,"POINT (3 4)"']);
    const { layers } = await GdalCLI.ogrinfoCsv(file);
    expect(layers[0]).toMatchObject({ geomColumn: 'shape_txt', extent: [3, 4, 3, 4] });
  });

  it('finds the geometry of a single-column CSV', async () => {
    // GDAL reports one geometry field as `geometry`, not `geometries`
    const file = csv('wkt_only.csv', ['shape_txt', '"POINT (1 2)"']);
    const { layers } = await GdalCLI.ogrinfoCsv(file);
    expect(layers[0]).toMatchObject({ geomColumn: 'shape_txt', extent: [1, 2, 1, 2] });
  });

  it('keeps the name of a column called WKT, which GDAL leaves unnamed', async () => {
    const file = csv('wkt_named.csv', ['id,WKT,v', '1,"POINT (1 2)",a', '2,"POINT (3 4)",b']);
    const { layers } = await GdalCLI.ogrinfoCsv(file);
    expect(layers[0]).toMatchObject({ geomColumn: 'WKT', extent: [1, 2, 3, 4] });
  });

  it('runs only the probe for a CSV with no geometry', async () => {
    const file = csv('table.csv', ['id,v', '1,10.5', '2,20.5']);
    const runSpy = jest.spyOn(GdalCLI as any, 'run');
    try {
      const { layers } = await GdalCLI.ogrinfoCsv(file);
      expect(layers[0]).toMatchObject({ geometry: 'None', geomColumn: null, extent: null, featureCount: 2 });
      expect(layers[0]!.fields.map(f => f.name)).toEqual(['id', 'v']);
      expect(runSpy).toHaveBeenCalledTimes(1);
    } finally {
      runSpy.mockRestore();
    }
  });

  it('reports an unknown feature count once the probe reaches its row limit', async () => {
    const file = csv('long.csv', ['id,v', ...Array.from({ length: 20 }, (_, i) => `${i},${i}`)]);
    const { layers } = await GdalCLI.ogrinfoCsv(file);
    expect(layers[0]!.featureCount).toBeNull();
  });

  it('reports no features for a header-only CSV', async () => {
    const file = csv('header_only.csv', ['id,v']);
    const { layers } = await GdalCLI.ogrinfoCsv(file);
    expect(layers[0]!.featureCount).toBe(0);
  });
});

const parseProgress = (buffer: string, last: number | null = null) => (GdalCLI as any).parseProgress(buffer, last);

/** Feeds chunks through parseProgress the way run() does, returning every reported percentage. */
function feed(chunks: string[]): number[] {
  const reported: number[] = [];
  let buffer = '';
  let last: number | null = null;
  for (const chunk of chunks) {
    const parsed = parseProgress(buffer + chunk, last);
    buffer = parsed.rest;
    last = parsed.last;
    reported.push(...parsed.percentages);
  }
  return reported;
}

describe('GdalCLI.parseProgress', () => {
  const FULL_BAR = '0...10...20...30...40...50...60...70...80...90...100 - done.\n';

  it('reports every marker of a complete bar', () => {
    expect(feed([FULL_BAR])).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  it('reports markers arriving one tick per chunk', () => {
    expect(feed(FULL_BAR.split(/(?=[.\d])/))).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  // Chunks coalesce arbitrarily under load; this is a real gdal_translate capture.
  it('reports markers from coalesced chunks', () => {
    const chunks = ['Input file size is 10, 10\n0', '...10...20...30...40...50', '...60...70...80...90...100 - done.\n'];
    expect(feed(chunks)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  it('holds back a trailing digit run until the next chunk completes it', () => {
    expect(feed(['0...10...20...30...40...50...60...70...80...90...10', '0 - done.\n'])).toEqual([
      0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100,
    ]);
  });

  it('reports nothing for a chunk that is only an incomplete number', () => {
    expect(parseProgress('10', 0)).toEqual({ percentages: [], rest: '10', last: 0 });
  });

  it('ignores gdal_translate preamble digits', () => {
    expect(feed(['Input file size is 6000, 6000\n', FULL_BAR])).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  // A square crop whose preamble digits are themselves valid percentages.
  it('ignores a preamble that reads as a percentage', () => {
    expect(feed(['Input file size is 100, 100\n', FULL_BAR])).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  it('ignores gdalwarp preamble digits', () => {
    const preamble = 'Creating output file that is 5984P x 3008L.\nProcessing s1.tif [1/2] : ';
    expect(feed([preamble, FULL_BAR])).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  // gdalwarp prints one bar per source file, so the percentage restarts mid-run.
  it('restarts on the second bar of a multi-source warp', () => {
    const chunks = [
      'Creating output file that is 5984P x 3008L.\nProcessing s1.tif [1/2] : 0',
      '...10...20...30...40...50...60...70...80...90',
      '...100 - done.\nProcessing s2.tif [2/2] : 0',
      '...10...20...30...40...50...60...70...80...90...100 - done.\n',
    ];
    expect(feed(chunks)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  it('ignores an out-of-sequence marker', () => {
    expect(feed(['0...10...', '90...', '20...'])).toEqual([0, 10, 20]);
  });

  it('reports a partial bar from a run that failed midway', () => {
    expect(feed(['0...10...20...30.'])).toEqual([0, 10, 20, 30]);
  });
});

describe('GdalCLI.translate progress reporting', () => {
  const SOURCE = writableAsset('raster/bdod_5-15cm_mean.tif');
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdalcli-progress-'));

  afterAll(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it('reports 0 to 100 in order for a real gdal_translate', async () => {
    const reported: number[] = [];
    await GdalCLI.translate(SOURCE, path.join(outputDir, 'out.tif'), ['-of', 'GTiff'], percent => {
      reported.push(percent);
    });

    expect(reported[0]).toBe(0);
    expect(reported.at(-1)).toBe(100);
    expect(reported).toEqual([...reported].sort((a, b) => a - b));
  });

  it('awaits an async callback before resolving', async () => {
    const reported: number[] = [];
    await GdalCLI.translate(SOURCE, path.join(outputDir, 'async.tif'), ['-of', 'GTiff'], async percent => {
      await new Promise(resolve => setImmediate(resolve));
      reported.push(percent);
    });

    expect(reported.at(-1)).toBe(100);
  });

  it('succeeds when the callback throws', async () => {
    await expect(
      GdalCLI.translate(SOURCE, path.join(outputDir, 'throws.tif'), ['-of', 'GTiff'], () => {
        throw new Error('progress write failed');
      }),
    ).resolves.toBeUndefined();

    expect(fs.existsSync(path.join(outputDir, 'throws.tif'))).toBe(true);
  });
});

describe('GdalCLI.transformPoints', () => {
  it('transforms EPSG:3857 to EPSG:4326 by default', async () => {
    // Pseudo-Mercator's false origin coincides exactly with lon 0, lat 0 — a fixed point any
    // correct implementation must hit exactly, unlike an arbitrary coordinate.
    const [[lon, lat]] = await GdalCLI.transformPoints('EPSG:3857', [[0, 0]]);
    expect(lon).toBeCloseTo(0, 6);
    expect(lat).toBeCloseTo(0, 6);
  });

  it('transforms a real corner coordinate within the accuracy gdaltransform itself reports', async () => {
    const [[lon, lat]] = await GdalCLI.transformPoints('EPSG:3857', [[-9034969.932, -3952516.771]]);
    expect(lon).toBeCloseTo(-81.1625158147591, 6);
    expect(lat).toBeCloseTo(-33.4299806691591, 6);
  });

  it('transforms to a custom destination SRS rather than always landing on EPSG:4326', async () => {
    // The reverse of the default-direction case above — needed by RasterFileWriter.cropToWindow,
    // which reprojects an EPSG:4326 AOI into a layer's native CRS rather than the other way round.
    const [[x, y]] = await GdalCLI.transformPoints('EPSG:4326', [[0, 0]], 'EPSG:3857');
    expect(x).toBeCloseTo(0, 6);
    expect(y).toBeCloseTo(0, 6);
  });

  it('transforms multiple points in one call, preserving order', async () => {
    const points = await GdalCLI.transformPoints('EPSG:3857', [
      [0, 0],
      [-9034969.932, -3952516.771],
    ]);
    expect(points).toHaveLength(2);
    expect(points[0]![0]).toBeCloseTo(0, 6);
    expect(points[1]![0]).toBeCloseTo(-81.1625158147591, 6);
  });

  it('returns an empty array without spawning a process', async () => {
    const runSpy = jest.spyOn(GdalCLI as any, 'run');
    try {
      expect(await GdalCLI.transformPoints('EPSG:3857', [])).toEqual([]);
      expect(runSpy).not.toHaveBeenCalled();
    } finally {
      runSpy.mockRestore();
    }
  });

  it('throws when gdaltransform returns a different number of points than requested', async () => {
    const runSpy = jest.spyOn(GdalCLI as any, 'run').mockResolvedValueOnce('1 2 0\n');
    try {
      await expect(
        GdalCLI.transformPoints('EPSG:3857', [
          [0, 0],
          [1, 1],
        ]),
      ).rejects.toThrow(/returned 1 point\(s\) for 2 input\(s\)/);
    } finally {
      runSpy.mockRestore();
    }
  });

  it("returns NaN for a point PROJ can't transform, rather than rejecting the whole batch", async () => {
    // Interrupted Goode Homolosine: the first point is off the globe, its false origin is not
    const [offGlobe, origin] = await GdalCLI.transformPoints('ESRI:54052', [
      [-19949750, 8361000],
      [0, 0],
    ]);
    expect(offGlobe).toEqual([NaN, NaN]);
    expect(origin![0]).toBeCloseTo(0, 6);
    expect(origin![1]).toBeCloseTo(0, 6);
  });
});

describe('GdalCLI.lonLatEnvelope', () => {
  it('is the min/max envelope for points that stay clear of the antimeridian', () => {
    expect(
      GdalCLI.lonLatEnvelope([
        [-10, 40],
        [20, 50],
        [5, 45],
      ]),
    ).toEqual([-10, 40, 20, 50]);
  });

  it('spans the antimeridian for points either side of it', () => {
    expect(
      GdalCLI.lonLatEnvelope([
        [178, -16],
        [-179, -18],
        [179.5, -17],
      ]),
    ).toEqual([178, -18, -179, -16]);
  });

  // ±180 is one meridian: an edge on it doesn't make the area cross it
  it('reads an east edge on the antimeridian, spelled -180, as 180', () => {
    expect(
      GdalCLI.lonLatEnvelope([
        [170, 10],
        [175, 12],
        [-180, 11],
      ]),
    ).toEqual([170, 10, 180, 12]);
  });

  it('reads a west edge on the antimeridian, spelled 180, as -180', () => {
    expect(
      GdalCLI.lonLatEnvelope([
        [180, 10],
        [-175, 12],
        [-170, 11],
      ]),
    ).toEqual([-180, 10, -170, 12]);
  });
});

describe('GdalCLI.envelopeUnion', () => {
  const ALASKA: Envelope = [157, 49, -117.3, 71.5];

  it('is the one envelope it is given', () => {
    expect(GdalCLI.envelopeUnion([ALASKA])).toEqual(ALASKA);
    expect(GdalCLI.envelopeUnion([[-10, 40, 20, 50]])).toEqual([-10, 40, 20, 50]);
  });

  it('keeps an envelope that lies inside another one crossing the antimeridian', () => {
    // Hawaii
    expect(GdalCLI.envelopeUnion([ALASKA, [-160.5, 18.9, -154.8, 22.2]])).toEqual([157, 18.9, -117.3, 71.5]);
  });

  it('joins envelopes either side of the antimeridian across it', () => {
    // New Zealand and Fiji
    expect(
      GdalCLI.envelopeUnion([
        [166, -47, 178.6, -34],
        [177, -20, -178, -16],
      ]),
    ).toEqual([166, -47, -178, -16]);
  });

  it('crosses the antimeridian when that is narrower, though neither envelope does', () => {
    // The US and Guam: 149° across the Pacific rather than 270° the other way round
    expect(
      GdalCLI.envelopeUnion([
        [-125, 24, -66, 50],
        [144.6, 13.2, 145, 13.7],
      ]),
    ).toEqual([144.6, 13.2, -66, 50]);
  });

  it('does not cross the antimeridian for one envelope nearly round the globe', () => {
    // Its two edges' points alone would give the 20° stretch it leaves out
    expect(GdalCLI.envelopeUnion([[-170, 0, 170, 10]])).toEqual([-170, 0, 170, 10]);
  });

  it('spans every longitude when the envelopes together go round the globe', () => {
    expect(
      GdalCLI.envelopeUnion([
        [-180, 0, -50, 10],
        [-60, 0, 100, 10],
        [90, 0, -170, 10],
      ]),
    ).toEqual([-180, 0, 180, 10]);
  });

  it('spans every longitude once a whole band of longitude is among them', () => {
    expect(GdalCLI.envelopeUnion([ALASKA, [-180, 40, 180, 60]])).toEqual([-180, 40, 180, 71.5]);
  });

  it('reads a west edge on the antimeridian, spelled 180, as -180', () => {
    expect(GdalCLI.envelopeUnion([[180, 0, -170, 10]])).toEqual([-180, 0, -170, 10]);
  });
});

describe('GdalCLI.extractEpsgFromWkt', () => {
  it('returns undefined for an empty or missing wkt', () => {
    expect(GdalCLI.extractEpsgFromWkt(undefined)).toBeUndefined();
    expect(GdalCLI.extractEpsgFromWkt('')).toBeUndefined();
  });

  it('reads the depth-1 ID off a WKT2 PROJCRS, skipping nested DATUM/METHOD/PARAMETER ids', () => {
    const wkt = `PROJCRS["WGS 84 / Pseudo-Mercator",
      BASEGEOGCRS["WGS 84", DATUM["World Geodetic System 1984"], ID["EPSG",4326]],
      CONVERSION["Popular Visualisation Pseudo-Mercator",
        METHOD["Popular Visualisation Pseudo Mercator", ID["EPSG",1024]],
        PARAMETER["Latitude of natural origin",0, ID["EPSG",8801]],
        PARAMETER["False northing",0, ID["EPSG",8807]]],
      CS[Cartesian,2],
      ID["EPSG",3857]]`;
    expect(GdalCLI.extractEpsgFromWkt(wkt)).toBe(3857);
  });

  it('returns undefined for a custom/unregistered projection with no depth-1 id, instead of a nested parameter id', () => {
    // A Lambert Azimuthal Equal Area with no EPSG code of its own — the WKT ends after CS/AXIS
    // with no depth-1 ID at all. The only ID present is the "False northing" parameter's own code
    // (8807), nested inside CONVERSION/PARAMETER — a real, unrelated CRS in spatial_ref_sys
    // (NAD83 / Alaska zone 5 + NAVD88 height), so returning it here would silently reproject to
    // the wrong place instead of failing.
    const wkt = `PROJCRS["Lambert_Azimuthal_Equal_Area",
      BASEGEOGCRS["WGS 84", DATUM["World Geodetic System 1984"], ID["EPSG",4326]],
      CONVERSION["Lambert Azimuthal Equal Area",
        METHOD["Lambert Azimuthal Equal Area", ID["EPSG",9820]],
        PARAMETER["Latitude of natural origin",5, ID["EPSG",8801]],
        PARAMETER["Longitude of natural origin",20, ID["EPSG",8802]],
        PARAMETER["False easting",0, ID["EPSG",8806]],
        PARAMETER["False northing",0, ID["EPSG",8807]]],
      CS[Cartesian,2],
      AXIS["(E)",east], AXIS["(N)",north]]`;
    expect(GdalCLI.extractEpsgFromWkt(wkt)).toBeUndefined();
  });

  it('reads a depth-1 id off a plain GEOGCRS with no nested ids to skip', () => {
    const wkt = `GEOGCRS["WGS 84", DATUM["World Geodetic System 1984"], CS[ellipsoidal,2], ID["EPSG",4326]]`;
    expect(GdalCLI.extractEpsgFromWkt(wkt)).toBe(4326);
  });
});

describe('GdalCLI.redactPaths', () => {
  const redactPaths = (text: string) => (GdalCLI as any).redactPaths(text);

  it('keeps the file name and drops the folders it sits in', () => {
    expect(
      redactPaths(
        "ERROR 4: `/tmp/soilhive-storage/2026/09/2026-09-16T13-57-03-494_invalid.geojson' not recognized as being in a supported file format.",
      ),
    ).toBe("ERROR 4: `2026-09-16T13-57-03-494_invalid.geojson' not recognized as being in a supported file format.");
  });

  it("redacts a single-quoted path, the form gdalinfo's own failure line uses", () => {
    expect(redactPaths("gdalinfo failed - unable to open '/tmp/soilhive-storage/2026/09/x.geojson'.")).toBe(
      "gdalinfo failed - unable to open 'x.geojson'.",
    );
  });

  it('redacts every path in a multi-line stderr, quoted or bare', () => {
    const stderr = ['ERROR 1: Cannot open /srv/data/uploads/in.tif', 'Warning 1: /vsimem/tmp_1234.vrt: band 1 has no nodata'].join('\n');
    expect(redactPaths(stderr)).toBe(['ERROR 1: Cannot open in.tif', 'Warning 1: tmp_1234.vrt: band 1 has no nodata'].join('\n'));
  });

  it('leaves messages that name no path untouched', () => {
    const stderr = 'ERROR 6: Attempt to create 0x0 dataset is illegal,sizes must be larger than zero.';
    expect(redactPaths(stderr)).toBe(stderr);
  });

  it('leaves a bare file name alone', () => {
    expect(redactPaths("ERROR 4: `invalid.geojson' not recognized")).toBe("ERROR 4: `invalid.geojson' not recognized");
  });
});

describe('GdalCLI.warnIfCalcUnavailable', () => {
  const originalPythonPath = process.env.PYTHONPATH;

  afterEach(() => {
    if (originalPythonPath === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = originalPythonPath;
    jest.restoreAllMocks();
  });

  it('says nothing when gdal_calc.py can load numpy', async () => {
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});
    await GdalCLI.warnIfCalcUnavailable();
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns, without throwing, when the Python gdal_calc.py runs cannot load numpy', async () => {
    // A numpy package that fails to import, found before the real one
    const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdalcli-no-numpy-'));
    fs.mkdirSync(path.join(fakeDir, 'numpy'));
    fs.writeFileSync(path.join(fakeDir, 'numpy', '__init__.py'), 'raise ModuleNotFoundError("No module named numpy")\n');
    process.env.PYTHONPATH = fakeDir;
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => {});

    try {
      await expect(GdalCLI.warnIfCalcUnavailable()).resolves.toBeUndefined();
      expect(warn).toHaveBeenLastCalledWith(
        expect.stringContaining('gdal_calc.py cannot run'),
        expect.objectContaining({ error: expect.stringContaining('No module named numpy') }),
      );
    } finally {
      fs.rmSync(fakeDir, { recursive: true, force: true });
    }
  });
});
