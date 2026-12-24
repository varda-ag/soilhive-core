import { describe, it, expect } from '@jest/globals';
import { randomBytes } from 'crypto';
import { Readable } from 'stream';
import { buffer } from 'stream/consumers';
import { setTimeout } from 'timers/promises';
import { S3Client } from '@aws-sdk/client-s3';
import yauzl from 'yauzl';
import { buildZip } from '../zip';
import { MAX_ZIP_SOURCES, findSources, openS3Zip, readSource, unpackedBytes } from '../../src/utils/zipSources';

const MB = 1024 * 1024;

const contentOf = async (names: string[], maxBytes = MB) => {
  const zipfile = await yauzl.fromBufferPromise(await buildZip(Object.fromEntries(names.map(name => [name, 'x']))), { autoClose: false });
  return findSources(zipfile, maxBytes);
};
const sourcesOf = async (names: string[]) => (await contentOf(names)).sources;
const namesOf = async (names: string[]) => (await sourcesOf(names))?.map(source => source.name) ?? null;

describe('findSources', () => {
  it('finds the rasters of every folder, in natural order, and passes over everything that goes with them', async () => {
    const names = await namesOf([
      ...['db/clay/15-30cm.tif', 'db/clay/5-15cm.TIFF', 'db/clay/5-15cm.tfw', 'db/clay/5-15cm.prj', 'db/clay/5-15cm.tif.aux.xml'],
      ...['db/README.pdf', 'db/preview.png', 'db/legend.csv', 'db/.DS_Store', 'db/clay/._5-15cm.tif', '__MACOSX/db/clay/x.tif'],
    ]);
    expect(names).toEqual(['db/clay/5-15cm.TIFF', 'db/clay/15-30cm.tif']);
  });

  it('finds a raster on its own', async () => {
    expect(await namesOf(['clay.tif'])).toEqual(['clay.tif']);
  });

  it('keeps the parts of each shapefile and geodatabase together', async () => {
    const sources = await sourcesOf([
      ...['eu/italy.shp', 'eu/italy.DBF', 'eu/italy.prj', 'it.aly.shp', 'it.aly.dbf', 'legend.csv'],
      ...['eu/soil.gdb/gdb', 'eu/soil.gdb/a1.gdbtable'],
    ]);
    expect(sources!.map(({ name, isBundle, parts }) => [name, isBundle, parts.map(part => part.name)])).toEqual([
      ['eu/italy.shp', true, ['italy.shp', 'italy.DBF', 'italy.prj']],
      ['eu/soil.gdb', true, ['soil.gdb/gdb', 'soil.gdb/a1.gdbtable']],
      ['it.aly.shp', true, ['it.aly.shp', 'it.aly.dbf']],
    ]);
    expect(sources!.map(unpackedBytes)).toEqual([3, 2, 2]);
  });

  it.each([
    ['tables, when there is nothing else', ['a.csv', 'b.xlsx', 'README.txt'], ['a.csv', 'b.xlsx']],
    ['a single vector source beside its folder', ['eu/italy.gpkg', 'README.txt'], ['eu/italy.gpkg']],
    // GDAL opens a folder of shapefiles, and of no other format
    ['a single vector file in the only folder', ['eu/italy.geojson'], ['eu/italy.geojson']],
    ['a single geodatabase in the only folder', ['eu/soil.gdb/gdb'], ['eu/soil.gdb']],
    ['a single shapefile two folders deep', ['eu/data/italy.shp'], ['eu/data/italy.shp']],
  ])('finds %s', async (_, names, expected) => {
    expect(await namesOf(names)).toEqual(expected);
  });

  it.each([
    ['a single vector source at the top', ['italy.shp', 'italy.dbf', 'legend.csv', 'README.txt']],
    ['a single shapefile in the only folder', ['eu/italy.shp', 'eu/italy.dbf', '__MACOSX/eu/._italy.shp', '.DS_Store']],
    ['no source', ['README.txt']],
  ])('keeps a ZIP of %s as it is', async (_, names) => {
    expect(await sourcesOf(names)).toBeNull();
  });

  it.each([
    [
      'rasters',
      ['db/clay.tif', 'db/silt.sdat', 'db/sand.tgz', 'db/legend.csv', 'db/lab.dbf', 'README.pdf'],
      ['db/silt.sdat', 'db/sand.tgz', 'README.pdf', 'db/lab.dbf', 'db/legend.csv'],
    ],
    ['a ZIP kept as it is', ['italy.shp', 'italy.dbf', 'legend.csv'], ['legend.csv']],
    ['tables', ['a.csv', 'b.xlsx'], []],
    // GDAL is given the file, or its folder, and loads it
    ['a file of another format on its own', ['soil.json', '.DS_Store', '__MACOSX/._soil.json'], []],
    ['a file of another format in the only folder', ['eu/soil.fgb'], []],
    // GDAL loads one of them at most
    ['several files of other formats in the only folder', ['eu/soil.fgb', 'eu/clay.fgb'], ['eu/soil.fgb', 'eu/clay.fgb']],
    [
      'rasters with sidecars and hidden files',
      ['clay.tif', 'clay.tfw', 'clay.prj', 'clay.tif.aux.xml', 'clay.tif.ovr', 'clay.tif.vat.dbf', '.DS_Store', '__MACOSX/._clay.tif'],
      [],
    ],
  ])('names the files left out: %s', async (_, names, skipped) => {
    expect((await contentOf(names)).skipped).toEqual(skipped);
  });

  it.each([
    ['rasters next to vector data', ['clay.tif', 'eu/italy.shp'], 'both raster and vector data (clay.tif, eu/italy.shp)'],
    ['data no load reads', ['clay.tif', 'silt.img', 'sand.zip'], "can't be loaded: silt.img, sand.zip."],
    ['too many sources', Array.from({ length: MAX_ZIP_SOURCES + 1 }, (_, i) => `${i}.tif`), 'at most 500'],
  ])('refuses %s', async (_, names, message) => {
    await expect(contentOf(names)).rejects.toMatchObject({ status: 400, message: expect.stringContaining(message) });
  });

  // archiver sets the flag that says a name is in UTF-8, and macOS doesn't
  const withoutUtf8Flag = (zip: Buffer): Buffer => {
    for (let at = zip.indexOf('PK\x01\x02'); at >= 0; at = zip.indexOf('PK\x01\x02', at + 1)) {
      zip.writeUInt16LE(zip.readUInt16LE(at + 8) & ~0x800, at + 8);
    }
    return zip;
  };

  it('reads names in UTF-8 without the flag that says so, as macOS writes them', async () => {
    const zip = withoutUtf8Flag(await buildZip({ 'Forêt/Argile_été.shp': 'x', 'Forêt/b.shp': 'x', 'Forêt/clé.sdat': 'x' }));
    const { sources, skipped } = await findSources(await yauzl.fromBufferPromise(zip, { autoClose: false }), MB);
    expect(sources!.map(({ name, parts }) => [name, parts[0]!.name])).toEqual([
      ['Forêt/Argile_été.shp', 'Argile_été.shp'],
      ['Forêt/b.shp', 'b.shp'],
    ]);
    expect(skipped).toEqual(['Forêt/clé.sdat']);
  });

  it('reads names that are not in UTF-8 as CP437', async () => {
    const zip = withoutUtf8Flag(await buildZip({ 'été.tif': 'x' }));
    // é is the byte 0x82 in CP437, and two bytes in UTF-8, so the name is padded to the same length
    for (let at = zip.indexOf('été.tif'); at >= 0; at = zip.indexOf('été.tif')) zip.write('\x82t\x82__.tif', at, 'latin1');
    const { sources } = await findSources(await yauzl.fromBufferPromise(zip, { autoClose: false }), MB);
    expect(sources!.map(({ name }) => name)).toEqual(['été__.tif']);
  });

  it('refuses a source larger than the maximum once unpacked', async () => {
    const zipfile = await yauzl.fromBufferPromise(await buildZip({ 'clay.tif': Buffer.alloc(3 * MB) }), { autoClose: false });
    await expect(findSources(zipfile, 2 * MB)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('clay.tif takes 3 MB'),
    });
  });
});

describe('readSource', () => {
  it.each([
    ['a raster', { 'a.tif': randomBytes(5000), 'b.tif': 'x' }],
    ['a shapefile', { 'a.shp': randomBytes(5000), 'b.shp': 'x' }],
  ])('keeps the error of %s with damaged data for a reader that comes late', async (_, entries) => {
    const zip = await buildZip(entries);
    // The data of the first entry comes after its header of 30 bytes and its name of 5
    zip.fill(0xff, 35, 45);
    const zipfile = await yauzl.fromBufferPromise(zip, { autoClose: false });
    const { sources } = await findSources(zipfile, MB);

    const stream = await readSource(zipfile, sources![0]!);
    // The storage adapter creates folders before it reads. An error with no listener would fail the test.
    await setTimeout(50);
    await expect(buffer(stream)).rejects.toThrow('invalid');
  });
});

describe('openS3Zip', () => {
  // Answers range requests from memory. A `broken` one drops the connection halfway through.
  const s3Of = (zip: Buffer, broken = false) => {
    const ranges: string[] = [];
    const send = async ({ input }: { input: { Range: string } }) => {
      const [, start, end] = /^bytes=(\d+)-(\d*)$/.exec(input.Range)!;
      const bytes = zip.subarray(Number(start), end ? Number(end) + 1 : undefined);
      const dropped = async function* () {
        yield bytes.subarray(0, bytes.length / 2);
        throw new Error('connection lost');
      };
      const isEntryData = ranges.push(input.Range) > 1 && bytes.length > 1000;
      const body = broken && isEntryData ? Readable.from(dropped()) : Readable.from(bytes);
      return { Body: Object.assign(body, { transformToByteArray: async () => bytes }) };
    };
    return { client: { send } as unknown as S3Client, ranges };
  };
  // Larger than the part of the ZIP that is read at once, so what comes before it is read in ranges
  const padding = randomBytes(9 * MB);
  const content = randomBytes(5000);

  const open = async (zip: Buffer, broken = false) => {
    const { client, ranges } = s3Of(zip, broken);
    const zipfile = await openS3Zip(client, { Bucket: 'bucket', Key: 'key' }, zip.length);
    return { zipfile, sources: (await findSources(zipfile, 10 * MB)).sources!, ranges };
  };

  it('reads the list of entries in one request, and a source without the rest of the ZIP', async () => {
    const { zipfile, sources, ranges } = await open(await buildZip({ 'a.tif': content, 'b.tif': 'x', 'padding.pdf': padding }));
    expect(ranges).toHaveLength(1);

    expect(await buffer(await readSource(zipfile, sources[0]!))).toEqual(content);
    expect(ranges).toHaveLength(3); // The entry's header, then its data
  });

  it.each([
    ['a raster', { 'a.tif': content, 'b.tif': 'x' }],
    ['a shapefile', { 'a.shp': content, 'a.dbf': 'x', 'b.shp': 'x' }],
  ])('fails when the connection drops while it reads %s', async (_, entries) => {
    const { zipfile, sources } = await open(await buildZip({ ...entries, 'padding.pdf': padding }), true);
    await expect(readSource(zipfile, sources[0]!).then(buffer)).rejects.toThrow('connection lost');
  });
});
