import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import archiver from 'archiver';
import { FileStorage } from '@flystorage/file-storage';
import FileService from '../../services/FileService';
import { EXPORT_CONFIG, RasterFileFormat } from './types';
import { log } from '../../utils/logger';
import { GdalCLI } from '../../utils/GdalCLI';

/**
 * Create a temporary directory for export files
 */
export async function createTempDirectory(): Promise<string> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), EXPORT_CONFIG.TEMP_DIR_PREFIX));
  return tempDir;
}

/**
 * Zip all files in a directory.
 * @param sourceDir - Directory containing files to zip
 * @param outputPath - Full path for the output zip file (including .zip extension)
 */
export async function zipFiles(sourceDir: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = archiver('zip', {
      zlib: { level: 9 }, // Maximum compression
    });

    output.on('close', () => {
      resolve();
    });

    archive.on('error', err => {
      reject(err);
    });

    archive.pipe(output);

    // Add all files from source directory
    archive.directory(sourceDir, false);

    archive.finalize();
  });
}

/**
 * Date time: <YYYY-MM-DD>_<HH-MM-SS>
 */
export function getDateTimeString(): string {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const date = String(year) + '-' + month + '-' + String(now.getUTCDate()).padStart(2, '0');
  const time =
    String(now.getUTCHours()).padStart(2, '0') +
    '-' +
    String(now.getUTCMinutes()).padStart(2, '0') +
    '-' +
    String(now.getUTCSeconds()).padStart(2, '0');
  return `${date}_${time}`;
}

/**
 * Generate the user-visible download filename.
 * Format: SoilHive_<YYYY-MM-DD>_<HH-MM-SS>.zip
 */
export function generateDownloadFilename(): string {
  const dateTimeString = getDateTimeString();
  return `SoilHive_${dateTimeString}.zip`;
}

/**
 * Generate the storage path for the export file.
 * Combines timestamp + filterId: human-readable for debugging, unique even for repeated exports of the same filter.
 * Format: exports/<YYYY>/<MM>/<YYYY-MM-DD>_<HH-MM-SS>_<filterId>.zip
 */
export function generateDownloadPath(filterId: string): string {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dateTimeString = getDateTimeString();
  return path.join(EXPORT_CONFIG.EXPORTS_BASE_PATH, String(year), month, `${dateTimeString}_${filterId}.zip`);
}

const DOWNLOAD_PATH = new RegExp(
  `^${EXPORT_CONFIG.EXPORTS_BASE_PATH}/\\d{4}/\\d{2}/\\d{4}-\\d{2}-\\d{2}_\\d{2}-\\d{2}-\\d{2}_[0-9a-f-]{36}\\.zip$`,
  'i',
);

/**
 * Whether a path is one generateDownloadPath gives. Check it before deleting the file a job's
 * `download_path` names: job data starts as the request's body, so a caller can put any path there.
 */
export const isDownloadPath = (storagePath: string): boolean => DOWNLOAD_PATH.test(storagePath);

/**
 * Copies every per-layer GeoPackage in `tempDir` into one `globalFilename` as its own raster table,
 * then deletes the per-layer file.
 *
 * PAM is off for the copy. Each per-layer file already holds its Band Statistics
 * (RasterFileWriter.embedBandStatistics), and with `-ot` GDAL marks the source band's metadata as
 * changed. The source is open read-only, so on close GDAL saves that metadata to a
 * `{layer}.gpkg.aux.xml` sidecar next to it. Only the `.gpkg` is deleted here, so the sidecar would
 * be left behind and `zipFiles` would add it to the download. The statistics still reach the merged
 * file, which stores them in its own gpkg metadata.
 */
export async function mergeGPKG(tempDir: string, globalFilename: string = 'export.gpkg'): Promise<void> {
  const vectorPath = path.join(tempDir, globalFilename);

  const rasterFiles = fs.readdirSync(tempDir).filter(f => f.endsWith(RasterFileFormat.GPKG) && f !== globalFilename);

  for (const rasterFile of rasterFiles) {
    const rasterPath = path.join(tempDir, rasterFile);
    const tableName = path.basename(rasterFile, '.gpkg');
    const appendMode = fs.existsSync(vectorPath);
    const args = [
      '--config',
      'GDAL_PAM_ENABLED',
      'NO',
      '-of',
      'GPKG',
      '-b',
      '1',
      '-co',
      `RASTER_TABLE=${tableName}`,
      '-co',
      'TILE_FORMAT=TIFF',
      '-ot',
      'Float32',
    ];
    if (appendMode) args.push('-co', 'APPEND_SUBDATASET=YES');
    await GdalCLI.translate(rasterPath, vectorPath, args);
    fs.unlinkSync(rasterPath);
  }
}

/**
 * Move zip file to download folder using storage engine
 * @param localZipPath - Path to the local zip file
 * @param downloadPath - Destination path in storage
 */
export async function moveToDownloadFolder(localZipPath: string, downloadPath: string): Promise<string> {
  const storage: FileStorage = FileService.getStorageEngine();

  // Streamed, never buffered: S3 goes through a multipart upload, local FS through a write stream
  await storage.write(downloadPath, fs.createReadStream(localZipPath));

  // Return the download path (can be used to construct URL)
  return downloadPath;
}

/**
 * Clean up temporary files and directories
 * @param tempDir - Temporary directory to remove
 */
export async function cleanupTempFiles(tempDir: string): Promise<void> {
  if (!tempDir || !fs.existsSync(tempDir)) {
    return;
  }

  try {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  } catch (error) {
    log.error(`Failed to cleanup temp directory ${tempDir}:`, { error: error as any });
    // Don't throw - cleanup failure shouldn't fail the job
  }
}

/**
 * Clean up temporary zip file
 * @param zipPath - Path to zip file to remove
 */
export async function cleanupTempZip(zipPath: string): Promise<void> {
  if (!zipPath || !fs.existsSync(zipPath)) {
    return;
  }

  try {
    await fs.promises.unlink(zipPath);
  } catch (error) {
    log.error(`Failed to cleanup temp zip ${zipPath}:`, { error: error as any });
    // Don't throw - cleanup failure shouldn't fail the job
  }
}
