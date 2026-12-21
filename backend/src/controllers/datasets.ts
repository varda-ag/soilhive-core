import { Request, Response } from 'express';
import StatusCodes from 'http-status-codes';
import VectorDataLoad from '../data-layer/VectorDataLoad';
import DataMappingService from '../services/DataMappingService';
import DatasetService from '../services/DatasetService';
import { CreateDatasetInput, UpdateDatasetInput } from '../types/DatasetInput';
import { getNewPath, idToSlug } from '../utils/slugs';
import DatasetFileMappingService from '../services/DatasetFileMappingService';
import { bumpCacheEpoch } from '../utils/cache-epoch';
import { refreshDaiStats } from '../data-layer/DaiStats';
import DatasetVersionService, { PublishSettings } from '../services/DatasetVersionService';
import { assertNotVersioned } from '../data-layer/DatasetVersions';
import { getEntity } from '../utils/slugs';
import DatasetEntity from '../entities/Dataset';
import { EntityType } from '../types/data';

const vectorDataLoad = new VectorDataLoad();
const dataMappingService = new DataMappingService();
const datasetService = new DatasetService();
const datasetFileMappingService = new DatasetFileMappingService();
const datasetVersionService = new DatasetVersionService();

export const getDatasets = async (req: Request, res: Response) => {
  const data = await datasetService.getDatasets(req.customData);
  await datasetService.decorateWithJobs(req.customData, data);
  await datasetService.decorateWithVersions(req.customData, data);
  await datasetService.decorateWithBbox(req.customData, data);
  datasetService.hideEditors(req.customData, data);
  res.json(idToSlug(data));
};

export const getDataset = async (req: Request, res: Response) => {
  const oldId = req.params['datasetId']! as string;
  const data = await datasetService.getDataset(req.customData, oldId);

  if (data.slug !== oldId) {
    const newPath = getNewPath(req.path, oldId, data.slug);
    res.redirect(StatusCodes.MOVED_PERMANENTLY, newPath);
    return;
  }

  await datasetService.decorateWithJobs(req.customData, [data]);
  await datasetService.decorateWithVersions(req.customData, [data]);
  await datasetService.decorateWithBbox(req.customData, [data]);
  datasetService.hideEditors(req.customData, [data]);
  res.json(idToSlug(data));
};

export const createDataset = async (req: Request, res: Response) => {
  const input: CreateDatasetInput = req.body;
  const data = await datasetService.createDataset(req.customData, input);
  res.status(StatusCodes.CREATED).json(idToSlug(data));
};

export const updateDataset = async (req: Request, res: Response) => {
  const input: UpdateDatasetInput = req.body;
  await datasetService.assertEditable(req.customData, req.params['datasetId']! as string);
  const data = await datasetService.updateDataset(req.customData, req.params['datasetId']! as string, input);
  res.json(idToSlug(data));
};

export const deleteDataset = async (req: Request, res: Response) => {
  const slug = req.params['datasetId']! as string;
  await datasetService.assertEditable(req.customData, slug);
  const dataset = await getEntity(req.customData, DatasetEntity, EntityType.DATASET, slug);
  await assertNotVersioned(req.customData.entityManager, dataset);
  await datasetService.deleteDataset(req.customData, slug);
  res.status(StatusCodes.NO_CONTENT).send();
};

export const createDatasetVersion = async (req: Request, res: Response) => {
  const version = await datasetVersionService.openVersion(req.customData, req.params['datasetId']! as string);
  await datasetService.decorateWithVersions(req.customData, [version]);
  res.status(StatusCodes.CREATED).json(idToSlug(version));
};

export const resetDatasetVersion = async (req: Request, res: Response) => {
  const job = await datasetVersionService.resetVersion(
    req.customData,
    req.params['datasetId']! as string,
    req.params['versionId']! as string,
  );
  res.status(StatusCodes.ACCEPTED).json(job);
};

export const discardDatasetVersion = async (req: Request, res: Response) => {
  const job = await datasetVersionService.discardVersion(
    req.customData,
    req.params['datasetId']! as string,
    req.params['versionId']! as string,
  );
  res.status(StatusCodes.ACCEPTED).json(job);
};

export const publishDatasetVersion = async (req: Request, res: Response) => {
  const settings: PublishSettings = req.body ?? {};
  const job = await datasetVersionService.publishVersion(
    req.customData,
    req.params['datasetId']! as string,
    req.params['versionId']! as string,
    settings,
  );
  res.status(StatusCodes.ACCEPTED).json(job);
};

export const postSoilData = async (req: Request, res: Response) => {
  const datasetFileMappingId = req.params['datasetFileMappingId'] as string;
  // An internal request is the running bulk load writing its own batches: locking it would fail every load
  if (!req.customData.token?.isInternalRequest) {
    await datasetService.assertEditable(req.customData, req.params['datasetId'] as string);
  }
  const datasetFileMapping = await datasetFileMappingService.getDatasetFileMapping(req.customData, datasetFileMappingId);
  const dataMappingConfig = await dataMappingService.parseDataMapping(req.customData, datasetFileMapping.data_mapping_id as string);
  const dataset = await datasetService.getDataset(req.customData, req.params['datasetId'] as string);
  for (const record of req.body) {
    await vectorDataLoad.rawRecordToDataModel(req.customData.entityManager, dataMappingConfig, record, dataset.id);
  }
  if (!req.customData.token?.isInternalRequest) {
    await refreshDaiStats(req.customData.entityManager, [dataset.id]);
    // Direct soil-data write outside pg-boss — invalidate cached spatial queries.
    await bumpCacheEpoch();
  }
  res.status(201).send();
};

export const getDatasetFiles = async (req: Request, res: Response) => {
  const id = req.params['datasetId']! as string;
  const datasetFileMappings = await datasetFileMappingService.getMappings(req.customData, id, undefined, ['file']);
  const files = datasetFileMappings.map(m => m.file);
  return res.json(idToSlug(files));
};

export const getDatasetMappings = async (req: Request, res: Response) => {
  const id = req.params['datasetId']! as string;
  const datasetFileMappings = await datasetFileMappingService.getMappings(req.customData, id, undefined, ['data_mapping']);
  const dataMappings = datasetFileMappings.map(m => m.data_mapping).filter(m => m !== null && m !== undefined);
  return res.json(idToSlug(dataMappings));
};

export const getEpsgCodes = async (req: Request, res: Response) => {
  const epsgCodes = datasetService.getEpsgCodes();
  res.json(epsgCodes);
};

export const getSoilData = async (req: Request, res: Response) => {
  await datasetService.assertFileStaged(req.customData, req.params['datasetFileMappingId']! as string);
  const data = await datasetService.getSoilData(
    req.customData,
    req.params['datasetFileMappingId']! as string,
    parseInt(req.query['limit'] as string),
    req.query['cursor'] as string,
    req.query['sort'] as string,
  );
  res.json(data);
};

export const getSoilDataCount = async (req: Request, res: Response) => {
  await datasetService.assertFileStaged(req.customData, req.params['datasetFileMappingId']! as string);
  const count = await datasetService.getSoilDataCount(req.customData, req.params['datasetFileMappingId']! as string);
  res.json({ count });
};

export const getSoilDataStats = async (req: Request, res: Response) => {
  await datasetService.assertFileStaged(req.customData, req.params['datasetFileMappingId']! as string);
  const data = await datasetService.getSoilDataStats(req.customData, req.params['datasetFileMappingId']! as string);
  res.json(data);
};
