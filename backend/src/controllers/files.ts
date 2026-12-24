import { NextFunction, Request, Response } from 'express';
import { FileStorage } from '@flystorage/file-storage';
import { StatusCodes } from 'http-status-codes';
import { idToSlug } from '../utils/slugs';
import FileService from '../services/FileService';
import DatasetFileMappingService from '../services/DatasetFileMappingService';
import { ErrorResponse } from '../utils/error';
import { verifySignedPath } from '../utils/presigned-url';
import * as path from 'path';
import { Readable } from 'stream';
import mime from 'mime-types';
import ConfigService from '../services/ConfigService';
import { JsonStorage } from '../entities/JsonStorage';
import { PatchFileInput } from '../interfaces/File';
import { IngestionStatus } from '../types/data';
import { LongRoleColumns } from '../types/DataMapping';
import { PROCEDURE_FIELDS } from '../utils/longFormat';

const fileService = new FileService();
const configService = new ConfigService();

// The logo is read into memory and stored in the database, so it gets a cap of its own, well
// under MAX_UPLOAD_SIZE_MB (ADR 0029's amendment)
const MAX_LOGO_SIZE_BYTES = 5 * 1024 * 1024;

export const fileUpload = async (req: Request, res: Response) => {
  res.status(StatusCodes.CREATED).json({ message: 'File uploaded successfully', file: req.files?.[0] });
};

export const fileDownload = async (req: Request, res: Response, next: NextFunction) => {
  const file = await fileService.getFile(req.customData, req.params['fileId']! as string);
  const fileKey = file.file_path as string;
  const exists = await fileService.exists(fileKey);
  if (!exists) {
    throw new ErrorResponse(`File ${req.params['fileId']} not found in ${fileKey}.`, StatusCodes.NOT_FOUND);
  }
  await downloadHelper(fileKey, res, next);
};

export const logoUpload = async (req: Request, res: Response) => {
  const repo = req.customData.entityManager.getRepository(JsonStorage);
  const fileKey = req.customData.uploadedFileInfo!.fileKey!;

  // The multer fileUploader has already streamed the logo to storage. Read it back, persist the
  // bytes in the DB (source of truth, see ADR 0015), then best-effort remove the storage copy.
  const storage = FileService.getStorageEngine();
  if ((await storage.fileSize(fileKey)) > MAX_LOGO_SIZE_BYTES) {
    await fileService.deleteFileFromStorage(fileKey).catch(() => {});
    throw new ErrorResponse(`The logo must be at most ${MAX_LOGO_SIZE_BYTES / (1024 * 1024)} MB`, StatusCodes.REQUEST_TOO_LONG);
  }
  const stream = await storage.read(fileKey);
  const buffer = await FileService.streamToBuffer(stream as Readable);
  await configService.setLogo(repo, { fileKey, bytes: buffer.toString('base64') });
  await fileService.deleteFileFromStorage(fileKey).catch(() => {
    // Orphaned storage copy is harmless; the DB already holds the logo.
  });

  await fileUpload(req, res);
};

export const logoDownload = async (req: Request, res: Response) => {
  const logo = await FileService.getLogo(req.customData.entityManager.getRepository(JsonStorage));
  if (!logo) {
    throw new ErrorResponse(`Custom logo not found`, StatusCodes.NOT_FOUND);
  }
  setDownloadHeaders(res, logo.fileKey);
  res.send(logo.buffer);
};

export const logoDelete = async (req: Request, res: Response) => {
  const repo = req.customData.entityManager.getRepository(JsonStorage);
  const logo = await configService.getLogoData(repo);
  if (logo?.fileKey) {
    // Legacy logos live only in storage; DB-backed logos have no storage copy to remove.
    if (!logo.bytes) {
      await fileService.deleteFileFromStorage(logo.fileKey);
    }
    await configService.deleteLogo(repo);
  }
  res.sendStatus(StatusCodes.NO_CONTENT);
};

export const createFile = async (req: Request, res: Response, next: NextFunction) => {
  let created;
  try {
    if (!req.customData.uploadedFileInfo) {
      throw new ErrorResponse('Uploaded file information missing from request', StatusCodes.BAD_REQUEST);
    }
    const spatial = (req.query['spatial'] as boolean | undefined) ?? true;
    created = await fileService.createFiles(
      req.customData,
      {
        name: req.customData.uploadedFileInfo.originalname!,
        file_path: req.customData.uploadedFileInfo.fileKey!,
      },
      spatial,
    );
    res.status(StatusCodes.CREATED).json({ files: idToSlug(created.files), skipped: created.skipped });
  } catch (err) {
    if (req.customData.uploadedFileInfo) {
      fileService.deleteFileFromStorage(req.customData.uploadedFileInfo.fileKey!);
    }
    created?.files.forEach(file => fileService.deleteFile(req.customData, file.slug));
    next(err);
  }
};

export const updateFile = async (req: Request, res: Response) => {
  const { fileId } = req.params;
  const input: PatchFileInput = req.body;
  const file = await fileService.getFile(req.customData, fileId! as string);
  if (input.epsg) {
    file.metadata = await FileService.withSuppliedCrs(file.metadata, input.epsg);
  } else if (input.epsg === null && file.metadata) {
    if (file.status === IngestionStatus.LOADED) {
      throw new ErrorResponse(`File '${file.slug}' is already loaded, so its CRS can't be removed`, StatusCodes.CONFLICT);
    }
    file.metadata = await FileService.withoutSuppliedCrs(file.metadata);
  }
  const result = await fileService.updateFile(req.customData, fileId! as string, file);
  res.json(idToSlug(result));
};

export const getFile = async (req: Request, res: Response) => {
  const { fileId } = req.params;

  const result = await fileService.getFile(req.customData, fileId! as string);

  res.json(idToSlug(result));
};

export const getMeasurementTypes = async (req: Request, res: Response) => {
  const { fileId } = req.params;
  const param = (name: string) => req.query[name] as string | undefined;

  const procedure_cols: NonNullable<LongRoleColumns['procedure_cols']> = {};
  for (const field of PROCEDURE_FIELDS) {
    const column = param(`${field}_col`);
    if (column) procedure_cols[field] = column;
  }
  const property_col = param('property_col');
  const unit_col = param('unit_col');
  const method_code_col = param('method_code_col');
  const roles: LongRoleColumns = {
    value_col: param('value_col')!,
    ...(property_col && { property_col }),
    ...(unit_col && { unit_col }),
    ...(method_code_col && { method_code_col }),
    procedure_cols,
  };
  const fixedProperty = param('fixed_property_id');
  if (!property_col === !fixedProperty) {
    throw new ErrorResponse('Give either property_col or fixed_property_id, and not both', StatusCodes.BAD_REQUEST);
  }

  const measurement_types = await fileService.getMeasurementTypes(req.customData, fileId! as string, roles, fixedProperty);
  res.json({ measurement_types });
};

export const deleteFile = async (req: Request, res: Response) => {
  const { fileId } = req.params;
  await DatasetFileMappingService.assertFileDeletable(req.customData, fileId! as string);
  await fileService.deleteFile(req.customData, fileId! as string);
  fileService.deleteFileFromStorage(fileId! as string);
  res.sendStatus(StatusCodes.NO_CONTENT);
};

export const download = async (req: Request, res: Response, next: NextFunction) => {
  const filename = req.params['filePath']! as string;
  const token = req.query['token'] as string;
  const overrideFilename = req.query['filename'] as string | undefined;

  // this checks token validity only. Token presence is checked by middleware thorugh openapi spec
  verifySignedPath(filename, token);

  await downloadHelper(filename, res, next, overrideFilename);
};

const sanitizeFilename = (name: string): string => name.replace(/[^a-zA-Z0-9._-]/g, '_');

const setDownloadHeaders = (res: Response, fileKey: string, overrideFilename?: string): void => {
  const basename = sanitizeFilename(overrideFilename ?? path.basename(fileKey));
  res.setHeader('Content-Disposition', `attachment; filename="${basename}"`);

  const contentType = mime.lookup(basename) || 'application/octet-stream';
  res.setHeader('Content-Type', contentType);
};

const downloadHelper = async (fileKey: string, res: Response, next: NextFunction, overrideFilename?: string) => {
  setDownloadHeaders(res, fileKey, overrideFilename);

  const storage: FileStorage = FileService.getStorageEngine();
  const fileStream = await storage.read(fileKey);

  // Pipe the file stream to the response
  fileStream.pipe(res);
  fileStream.on('error', err => {
    next(err);
  });
};
