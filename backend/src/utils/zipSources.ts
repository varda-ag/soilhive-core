import { isUtf8 } from 'buffer';
import { once } from 'events';
import path from 'path';
import { PassThrough, Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import archiver from 'archiver';
import { StatusCodes } from 'http-status-codes';
import yauzl, { Entry, ZipFile } from 'yauzl';
import { ErrorResponse } from './error';
import { entryKind } from './zip';

export const MAX_ZIP_SOURCES = 500;

const RASTERS = ['.tif', '.tiff'];
const MAPS = ['.gpkg', '.geojson', '.gml', '.kml', '.kmz'];
const TABLES = ['.csv', '.xlsx'];
// Data no load reads from a ZIP. Refused rather than skipped, so that it isn't lost without a word.
const UNLOADABLE = [
  ...['.img', '.asc', '.nc', '.jp2', '.vrt', '.adf', '.grd', '.bil', '.flt', '.hdf', '.h5', '.grib'],
  ...['.zip', '.7z', '.rar', '.tar', '.gz'],
];
const GEODATABASE = /^(.*?\.gdb)\//i;
const SHAPEFILE_PART = /^(.+?)\.(shp|shx|dbf|prj|cpg|qpj|sbn|sbx|qix|shp\.xml)$/i;
const SHAPEFILE_IN_FOLDER = /^[^/]+\/[^/]+\.shp$/i;
// Files that go with a raster or shapefile and hold no data of their own
const SIDECAR = /\.(tfw|tifw|tiffw|wld|prj|qpj|cpg|ovr|msk|rrd|aux|(aux|tiff?|shp)\.xml|vat\.dbf)$/i;

const MB = 1024 * 1024;
// The bit of an entry's flags that says its name is in UTF-8
const UTF8_FLAG = 0x800;

/** What becomes one File: a raster, a vector file, or a shapefile or geodatabase with all its parts. */
export interface ZipSource {
  /** Its path in the ZIP, which its File is named after. */
  name: string;
  isRaster: boolean;
  /** Its parts only work together, so they are stored as a ZIP of their own. */
  isBundle: boolean;
  parts: { entry: Entry; name: string }[];
}

export interface ZipContent {
  /** null when the ZIP is to be kept as it is: it holds a single vector source where getMainFilePath finds it, or none. */
  sources: ZipSource[] | null;
  /** The files left out, for the user to check. Without sidecars and the hidden files of an operating system. */
  skipped: string[];
}

export const unpackedBytes = ({ parts }: ZipSource): number => parts.reduce((total, { entry }) => total + entry.uncompressedSize, 0);

const listNames = (names: string[]): string => names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');

/**
 * The path of an entry. macOS writes UTF-8 without the flag that says so, which yauzl reads as CP437.
 * extractZip keeps yauzl's names: the `layer_name` of a File already uploaded comes from them.
 */
const entryPath = ({ fileName, fileNameRaw, generalPurposeBitFlag, extraFields }: Entry): string =>
  isUtf8(fileNameRaw) ? yauzl.getFileNameLowLevel(generalPurposeBitFlag | UTF8_FLAG, fileNameRaw, extraFields, false) : fileName;

const refuse = (message: string): never => {
  throw new ErrorResponse(message, StatusCodes.BAD_REQUEST);
};

/**
 * What an uploaded ZIP holds. Read from the ZIP's list of entries, so one that breaks a rule is
 * refused before anything is unpacked. Tables next to rasters or maps are taken for legends, and
 * skipped like documents.
 */
export const findSources = async (zipfile: ZipFile, maxSourceBytes: number): Promise<ZipContent> => {
  const rasters: ZipSource[] = [];
  const maps: ZipSource[] = [];
  const tables: ZipSource[] = [];
  const unloadable: string[] = [];
  const skipped: string[] = [];
  const bundles = new Map<string, ZipSource>();
  const topLevel = new Set<string>();

  const addToBundle = (key: string, entry: Entry, partName: string): ZipSource => {
    const bundle = bundles.get(key) ?? { name: '', isRaster: false, isBundle: true, parts: [] };
    bundle.parts.push({ entry, name: partName });
    return bundles.set(key, bundle).get(key)!;
  };

  for await (const entry of zipfile.eachEntry()) {
    const kind = entryKind(entry);
    if (kind === 'skip') continue;
    const name = entryPath(entry);
    const baseName = path.posix.basename(name);
    // What getMainFilePath sees at the top of the ZIP
    if (!name.startsWith('.')) topLevel.add(name.split('/')[0]!);
    if (kind === 'directory') continue;

    const geodatabase = GEODATABASE.exec(name)?.[1];
    if (geodatabase) {
      addToBundle(geodatabase, entry, path.posix.relative(path.posix.dirname(geodatabase), name)).name = geodatabase;
      continue;
    }
    // .DS_Store, and the ._clay.tif macOS writes next to clay.tif
    if (baseName.startsWith('.')) continue;

    const extension = path.posix.extname(name).toLowerCase();
    const shapefile = SHAPEFILE_PART.exec(name)?.[1];
    if (shapefile) {
      const bundle = addToBundle(shapefile.toLowerCase(), entry, baseName);
      if (extension === '.shp') bundle.name = name;
      continue;
    }

    const source = (isRaster: boolean): ZipSource => ({ name, isRaster, isBundle: false, parts: [{ entry, name: baseName }] });
    if (RASTERS.includes(extension)) rasters.push(source(true));
    else if (MAPS.includes(extension)) maps.push(source(false));
    else if (TABLES.includes(extension)) tables.push(source(false));
    else if (UNLOADABLE.includes(extension)) unloadable.push(name);
    else skipped.push(name);
  }
  for (const bundle of bundles.values()) {
    if (bundle.name) maps.push(bundle);
    // Without its .shp, a .prj or .dbf is a raster's sidecar or a table no load reads
    else skipped.push(...bundle.parts.map(({ entry }) => entryPath(entry)));
  }

  if (unloadable.length > 0) {
    refuse(
      `The ZIP holds files that can't be loaded: ${listNames(unloadable)}. Convert rasters to GeoTIFF, unpack inner archives, and upload again.`,
    );
  }
  if (rasters.length > 0 && maps.length > 0) {
    refuse(
      `The ZIP holds both raster and vector data (${rasters[0]!.name}, ${maps[0]!.name}). A dataset holds one or the other: upload them in separate ZIPs.`,
    );
  }

  const sources = [rasters, maps, tables].find(found => found.length > 0) ?? [];
  if (sources !== tables) skipped.push(...tables.map(table => table.name));
  const [first] = sources;
  const leftOut = skipped.filter(name => !SIDECAR.test(name));
  // Without a source, GDAL is given the only file or folder at the top of the ZIP, and so loads a file on its own
  const isLoaded = !first && topLevel.size === 1 && leftOut.length === 1;
  const content = { sources, skipped: isLoaded ? [] : leftOut };

  // The only folder of a ZIP is given to GDAL whole, which opens one of shapefiles but not of other formats
  const isFound = (name: string) => !name.includes('/') || (topLevel.size === 1 && SHAPEFILE_IN_FOLDER.test(name));
  if (!first || (sources.length === 1 && !first.isRaster && isFound(first.name))) {
    return { ...content, sources: null };
  }
  if (sources.length > MAX_ZIP_SOURCES) {
    refuse(`The ZIP holds ${sources.length} files to load, and can hold at most ${MAX_ZIP_SOURCES}: split it into several ZIPs.`);
  }
  for (const source of sources) {
    const bytes = unpackedBytes(source);
    if (bytes > maxSourceBytes) {
      refuse(
        `${source.name} takes ${Math.ceil(bytes / MB)} MB unpacked, and a file can take at most ${Math.floor(maxSourceBytes / MB)} MB.`,
      );
    }
  }
  sources.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  return content;
};

/** Holds an error of `stream` until its output is read. With no listener yet, it would stop the process. */
const holdErrors = (stream: Readable): Readable => {
  const output = new PassThrough();
  pipeline(stream, output).catch(() => {});
  return output;
};

/** What to store for a source: its bytes, or a ZIP of its parts. */
export const readSource = async (zipfile: ZipFile, source: ZipSource): Promise<Readable> =>
  source.isBundle ? zipParts(zipfile, source.parts) : holdErrors(await zipfile.openReadStreamPromise(source.parts[0]!.entry));

const zipParts = (zipfile: ZipFile, parts: ZipSource['parts']): Readable => {
  const archive = archiver('zip');
  const output = holdErrors(archive);

  const addParts = async () => {
    // One at a time: a geodatabase has hundreds of parts, and on S3 each open one holds a connection
    for (const { entry, name } of parts) {
      const part = await zipfile.openReadStreamPromise(entry);
      // archiver doesn't listen for the errors of what it is given
      part.once('error', error => archive.destroy(error));
      const added = once(archive, 'entry');
      archive.append(part, { name });
      await added;
    }
    await archive.finalize();
  };
  addParts().catch(error => archive.destroy(error));
  return output;
};

// Holds the list of entries of any ZIP but one of tens of thousands of files
const S3_TAIL_BYTES = 8 * MB;

/** Reads a ZIP on S3 in ranges. Its end is read once, as yauzl reads the list of entries in two reads per entry. */
class S3ZipReader extends yauzl.RandomAccessReader {
  constructor(
    private readonly client: S3Client,
    private readonly object: { Bucket: string; Key: string },
    private readonly tailStart: number,
    private readonly tail: Buffer,
  ) {
    super();
  }

  override _readStreamForRange(start: number, end: number): Readable {
    if (start >= this.tailStart) {
      return Readable.from(this.tail.subarray(start - this.tailStart, end - this.tailStart));
    }
    const output = new PassThrough();
    this.client
      .send(new GetObjectCommand({ ...this.object, Range: `bytes=${start}-${end - 1}` }))
      .then(({ Body }) => pipeline(Body as Readable, output))
      .catch(error => output.destroy(error));
    return output;
  }
}

/** Opens a ZIP on S3 without downloading it. */
export const openS3Zip = async (client: S3Client, object: { Bucket: string; Key: string }, size: number): Promise<ZipFile> => {
  const tailStart = Math.max(0, size - S3_TAIL_BYTES);
  const { Body } = await client.send(new GetObjectCommand({ ...object, Range: `bytes=${tailStart}-` }));
  const tail = Buffer.from(await Body!.transformToByteArray());
  return yauzl.fromRandomAccessReaderPromise(new S3ZipReader(client, object, tailStart, tail), size, { autoClose: false });
};
