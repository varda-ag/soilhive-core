import { v7 as uuidv7 } from 'uuid';
import DatasetEntity from '../entities/Dataset';
import FileEntity from '../entities/File';
import DataMappingEntity from '../entities/DataMapping';
import FeatureEntity from '../entities/Feature';
import LayerEntity from '../entities/Layer';
import SoilPropertyEntity from '../entities/SoilProperty';
import SoilPropertyCategoryEntity from '../entities/SoilPropertyCategory';
import DatasetLayerEntity from '../entities/DatasetLayer';
import ProcedureEntity from '../entities/Procedure';
import ObservationEntity from '../entities/Observation';
import LicenseEntity from '../entities/License';
import UnitConversionEntity from '../entities/UnitConversion';
import { getPolygonFromBbox } from './geometry';
import { getDataSource, getEntityManager } from './data-source';
import { GISDataType, IngestionStatus, UnitConversionType, VocabularyType } from '../types/data';
import { PropertyMapping } from '../interfaces/PropertyMapping';
import assert from 'assert';
import path from 'path';
import fs from 'fs';
import { getRawTableName } from './utils';
import DatasetFileMappingEntity from '../entities/DatasetFileMapping';
import VocabularyEntity from '../entities/Vocabulary';
import RasterLayerEntity from '../entities/RasterLayer';
import RasterLayerAssetEntity from '../entities/RasterLayerAsset';
import { log } from './logger';
import { ingestRaster } from '../services/RasterIngestService';

export interface PropertyInfo {
  property_name: string;
  procedure_name?: string;
  min_val?: number;
  max_val?: number;
  original_unit?: string;
  standard_unit?: string;
  conversion_formula?: string;
  classes: object | null;
}

const randomInRange = (min: number, max: number): number => {
  return Math.random() * (max - min) + min;
};

const randomsInRange = (min: number, max: number, count: number): number[] => {
  const arr: number[] = [];
  for (let i = 0; i < count; i++) {
    arr.push(randomInRange(min, max));
  }
  return arr;
};

const randomSquareCoordinates = (spatial_extent: number[], side: number = 0.00001) => {
  const minX = randomInRange(spatial_extent[0]!, spatial_extent[2]!);
  const minY = randomInRange(spatial_extent[1]!, spatial_extent[3]!);
  const maxX = minX + side;
  const maxY = minY + side;
  const polygon = getPolygonFromBbox([minX, minY, maxX, maxY]);
  return polygon.coordinates;
};

export const syntheticDataOptions = {
  id: 1,
  spatial_extent: [0, 0, 1, 1],
  featureCount: 1,
  observationsPerLayer: 1,
  depthLayers: 1,
  soilPropertyNames: ['ph'],
  addNullValues: false,
  featureCoordinates: undefined, // Same as GeoJSON coordinates
  featureGeometryType: GISDataType.POINT,
  showProgress: false,
  useProgressiveObservationValues: false,
  datasetLicense: undefined,
  squareSide: 0.00001,
};

export const syntheticIngestionDataOptions = {
  id: 1,
  spatial_extent: [0, 0, 1, 1],
  columnMapping: {
    upper_depth: 'min_depth',
    lower_depth: 'max_depth',
    date: 'sampling_date',
    licence: 'license',
    layer_name: 'horizon',
    bdfi33: {
      property_name: 'Bulk Density',
      procedure_name: 'Fine earth 33kPa',
      conversion_formula: 'x*10',
      original_unit: 'kg/dm3',
      standard_unit: 'mmolc/dm3',
      max_val: 14,
    },
    bdfiod: {
      property_name: 'Bulk Density 2',
      procedure_name: 'Fine earth oven dry',
      conversion_formula: 'x/10',
      original_unit: 'kg/cm3',
      standard_unit: 'mmolc/dm3',
      min_val: 0.1,
    },
    drop_records: [10136, 10137],
  },
  createTable: true,
  tableRows: 'ALL',
  showProgress: false,
};

export const addDataset = async (
  name: string,
  spatial_extent: number[],
  gis_datatype: GISDataType = GISDataType.POINT,
  licenses: string[] = [],
): Promise<DatasetEntity> => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(DatasetEntity);
  const dataset = repo.create({
    id: uuidv7(),
    name,
    slug: name,
    created_by: 'tests',
    gis_datatype,
    licenses,
    status: IngestionStatus.PUBLISHED,
    spatial_extent: getPolygonFromBbox(spatial_extent),
    visibility: 'public',
  });
  const saved = await repo.save(dataset);
  // The slug trigger replaces the slug given with one made from the name, and records that one in
  // slug_history. Returned as stored, so a caller that requests the Dataset by it, or saves the entity
  // again, uses the real one: saving the one given breaks the deferred FK to slug_history at commit.
  const { slug } = await repo.findOneOrFail({ where: { id: saved.id }, select: { id: true, slug: true } });
  saved.slug = slug;
  return saved;
};

/** A Dataset not published yet (PENDING), as one reaching its first load is: loads into a PUBLISHED Dataset are refused. */
export const addUnpublishedDataset = async (
  name: string,
  spatial_extent: number[],
  gis_datatype: GISDataType = GISDataType.POINT,
): Promise<DatasetEntity> => {
  const dataset = await addDataset(name, spatial_extent, gis_datatype);
  await (await getDataSource()).getRepository(DatasetEntity).update({ id: dataset.id }, { status: IngestionStatus.PENDING });
  dataset.status = IngestionStatus.PENDING;
  return dataset;
};

export const addFile = async (name: string = 'test_file'): Promise<FileEntity> => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(FileEntity);
  const file = repo.create({
    name,
    file_path: name,
    created_by: 'tests',
  });
  const newFile = await repo.save(file, { reload: true });
  return await repo.findOneByOrFail({ id: newFile.id });
};

// Attaches an already-existing File to a Raster Layer as a Raster Layer Asset — used to give
// two exported layers the same underlying File (the export job's dedup-vs-layout scenario).
export const addAssetToRasterLayer = async (rasterLayerId: string, fileId: string): Promise<RasterLayerAssetEntity> => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(RasterLayerAssetEntity);
  return await repo.save(repo.create({ raster_layer_id: rasterLayerId, file_id: fileId }));
};

// Creates a Raster Layer Asset backed by a real File whose bytes are actually written under
// LOCAL_STORAGE_ROOT_FOLDER, so FileService can read it back (unlike addFile, which only
// creates the DB row). Each call gets its own storage key so fixtures never collide.
export const addRasterLayerAsset = async (rasterLayerId: string, filename: string, content: string): Promise<FileEntity> => {
  const storageRoot = process.env.LOCAL_STORAGE_ROOT_FOLDER!;
  const relativePath = path.join('raster-layer-assets', `${uuidv7()}-${filename}`);
  fs.mkdirSync(path.dirname(path.join(storageRoot, relativePath)), { recursive: true });
  fs.writeFileSync(path.join(storageRoot, relativePath), content);

  const dataSource = await getDataSource();
  const file = await dataSource
    .getRepository(FileEntity)
    .save(dataSource.getRepository(FileEntity).create({ name: filename, file_path: relativePath, created_by: 'tests' }));
  await addAssetToRasterLayer(rasterLayerId, file.id);
  return file;
};

/** Data mappings are unique by content (data_mapping_hash), so an existing match is returned rather than duplicated. */
export const addDataMapping = async (data_mapping: object): Promise<DataMappingEntity> => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(DataMappingEntity);
  const existing = await repo
    .createQueryBuilder('dm')
    .where(`dm.data_mapping_hash = encode(sha256(CAST(:data_mapping AS jsonb)::TEXT::BYTEA), 'hex')`, {
      data_mapping: JSON.stringify(data_mapping),
    })
    .getOne();
  if (existing) {
    return existing;
  }
  const mapping = repo.create({
    data_mapping,
    created_by: 'tests',
  });
  return await repo.save(mapping);
};

export const addDatasetFileMapping = async (datasetId: string, dataMappingId: string): Promise<DatasetFileMappingEntity> => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(DatasetFileMappingEntity);
  const datasetFileMapping = repo.create({
    dataset_id: datasetId,
    data_mapping_id: dataMappingId,
  });
  return await repo.save(datasetFileMapping);
};

export const addFeatures = async (type: GISDataType, coordinatesArray) => {
  const dataSource = await getDataSource();
  const geom_type: string = type === GISDataType.POINT ? 'Point' : 'Polygon';
  const result = await dataSource
    .createQueryBuilder()
    .insert()
    .into(FeatureEntity)
    .values(
      coordinatesArray.map(coordinates => {
        return { geom: { type: geom_type as any, coordinates } };
      }),
    )
    .orUpdate(['geom'], ['geom_hash'])
    .returning('*')
    .execute();
  return result.raw;
};

export const addLicense = async (name: string) => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(LicenseEntity);
  const license = repo.create({ name }); // Only set name. Slug is calculated by DB
  const saved = await repo.save(license);
  return await repo.findOneByOrFail({ id: saved.id });
};

export const addUnitConversion = async (
  property_id: string,
  original_unit: string = 'test_unit',
  conversion_formula: string = 'x / 10',
  type: UnitConversionType = UnitConversionType.SIMPLE,
): Promise<UnitConversionEntity> => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(UnitConversionEntity);
  const unitConversion = repo.create({
    original_unit_of_measurement: original_unit,
    property_id,
    conversion_formula,
    type,
  });
  await repo.save(unitConversion);
  return await repo.findOneByOrFail({ id: unitConversion.id });
};

export const addLayer = async (
  license?: string,
  sampling_date?: string,
  min_depth?: number,
  max_depth?: number,
  horizon?: string,
): Promise<LayerEntity> => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(LayerEntity);

  // Build object excluding undefined
  const layerData: Partial<LayerEntity> = {};
  if (license !== undefined) layerData.license = license;
  if (sampling_date !== undefined) layerData.sampling_date = sampling_date;
  if (min_depth !== undefined) layerData.min_depth = min_depth;
  if (max_depth !== undefined) layerData.max_depth = max_depth;
  if (horizon !== undefined) layerData.horizon = horizon;

  const layer = repo.create(layerData);
  return await repo.save(layer);
};

export const addCategory = async (name: string = 'test_category') => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(SoilPropertyCategoryEntity);
  const soilProperty = repo.create({
    slug: name,
    category_name: name,
    category_acronym: name,
  });
  return await repo.save(soilProperty);
};

export const addSoilProperty = async (
  name: string,
  category_id: string,
  standard_unit: string = 'mg/kg',
  classes: object | null = null,
) => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(SoilPropertyEntity);
  const soilProperty = repo.create({
    property_name: name,
    property_acronym: name,
    category_id,
    standard_unit,
    classes,
  });
  await repo.save(soilProperty);
  return await repo.findOneByOrFail({ id: soilProperty.id });
};

export const addDatasetLayer = async (dataset_id: string, layer_id: string, feature_id: string, soil_property_id: string) => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(DatasetLayerEntity);
  const datasetLayer = repo.create({
    dataset_id,
    layer_id,
    feature_id,
    soil_property_id,
  });
  return await repo.save(datasetLayer);
};

export const addDatasetLayers = async (dataset_id: string, layer_id: string, feature_ids: string[], soil_property_ids: string[]) => {
  assert(feature_ids.length === soil_property_ids.length, 'feature_ids and soil_property_ids must have the same length');
  const values: any = [];
  for (let i = 0; i < feature_ids.length; i++) {
    values.push({
      dataset_id,
      layer_id,
      feature_id: feature_ids[i],
      soil_property_id: soil_property_ids[i],
    });
  }

  const dataSource = await getDataSource();
  const result = await dataSource.createQueryBuilder().insert().into(DatasetLayerEntity).values(values).returning('*').execute();
  return result.raw;
};

export const addVocabulary = async (name: string, category: VocabularyType): Promise<VocabularyEntity> => {
  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(VocabularyEntity);
  const vocab = repo.create({ name, category });
  const saved = await repo.save(vocab);
  const reloaded = await repo.findOneBy({ id: saved.id });
  return reloaded!;
};

export const addProcedure = async (procedure: string = 'test_procedure') => {
  const dataSource = await getDataSource();
  const procedureVocabularyRepo = dataSource.getRepository(VocabularyEntity);
  const newSamplePretreatment = procedureVocabularyRepo.create({
    name: procedure,
    category: VocabularyType.SAMPLE_PRETREATMENT,
  });
  const savedSamplePretreatment = await procedureVocabularyRepo.save(newSamplePretreatment);
  const procedureRepo = dataSource.getRepository(ProcedureEntity);
  const newProcedure = procedureRepo.create({
    sample_pretreatment_id: savedSamplePretreatment.id,
  });
  const savedProcedure = await procedureRepo.save(newProcedure);
  return await procedureRepo.findOneByOrFail({ id: savedProcedure.id });
};

export const addObservations = async (values: number[], procedure_id: string, dataset_layer_id: string) => {
  const dataSource = await getDataSource();
  const result = await dataSource
    .createQueryBuilder()
    .insert()
    .into(ObservationEntity)
    .values(
      values.map(value => ({
        value,
        procedure_id,
        dataset_layer_id,
      })),
    )
    .returning('*')
    .execute();
  return result.raw;
};

export interface SyntheticDataset {
  dataset: DatasetEntity;
  features?: FeatureEntity[];
  raster_layers?: RasterLayerEntity[];
  soilProperties: SoilPropertyEntity[];
  procedure?: ProcedureEntity; // the procedure of every Observation of a vector Dataset
}

export const addSyntheticData = async (syntheticDataOptions): Promise<SyntheticDataset> => {
  const {
    id,
    spatial_extent,
    featureCount,
    featureCoordinates,
    featureGeometryType,
    observationsPerLayer,
    soilPropertyNames,
    depthLayers,
    addNullValues,
    useProgressiveObservationValues,
    datasetLicense,
    squareSide,
  } = syntheticDataOptions;
  assert(featureCount > 0, 'featureCount must be greater than 0');
  assert(observationsPerLayer > 0, 'observationsPerLayer must be greater than 0');
  assert(depthLayers > 0, 'depthLayers must be greater than 0');
  assert(spatial_extent.length === 4, 'spatial_extent must be an array of 4 numbers [minX, minY, maxX, maxY]');
  assert(soilPropertyNames.length > 0, 'soilPropertyNames must be a non-empty array of strings');
  const year = 2020 + (id % 10); // Vary year between 2020-2029
  const license = await addLicense(datasetLicense ?? `test_license_${id}`);
  const dataset = await addDataset(`test_dataset_${id}`, spatial_extent, featureGeometryType, [license.slug]);
  dataset.soil_depth = { min: 0, max: depthLayers * 10 };
  dataset.reference_period_start = `${year}-01-01`;
  dataset.reference_period_stop = `${year}-12-31`;
  await dataset.save();
  const category = await addCategory(`test_category_${id}`);
  const soilProperties: SoilPropertyEntity[] = [];
  for (let i = 0; i < soilPropertyNames.length; i++) {
    soilProperties.push(await addSoilProperty(soilPropertyNames[i], category.id));
  }
  const procedure = await addProcedure(`test_procedure_${id}`);
  const coordinates: [number, number][] = [];
  if (featureCoordinates) {
    // Coordinates provided explicitly
    coordinates.push(...featureCoordinates);
  } else {
    // Random coordinates within spatial_extent
    for (let i = 0; i < featureCount; i++) {
      if (featureGeometryType === GISDataType.POINT) {
        coordinates.push([randomInRange(spatial_extent[0], spatial_extent[2]), randomInRange(spatial_extent[1], spatial_extent[3])]);
      } else {
        coordinates.push(randomSquareCoordinates(spatial_extent, squareSide) as any);
      }
    }
  }
  const features: FeatureEntity[] = await addFeatures(featureGeometryType, coordinates);
  if (syntheticDataOptions.showProgress) {
    log.info(`Generated ${featureCount} random features.`);
  }
  let counter = 1;
  for (let depthLayer = 0; depthLayer < depthLayers; depthLayer++) {
    const depth = depthLayer * 10;
    const layer = await addLayer(datasetLicense ? undefined : license.id, `${year}-01-01`, depth, depth + 10, `A${depthLayer}`);
    const datasetLayers = await addDatasetLayers(
      dataset.id,
      layer.id,
      features.map(f => f.id),
      features.map(_ => soilProperties[depthLayer % soilPropertyNames.length]!.id),
    );
    for (let i = 0; i < featureCount; i++) {
      if (useProgressiveObservationValues) {
        const values: number[] = [];
        for (let i = 0; i < observationsPerLayer; i++) {
          values.push(counter++);
        }
        await addObservations(values, procedure.id, datasetLayers[i].id);
      } else {
        await addObservations(randomsInRange(0, 100, observationsPerLayer), procedure.id, datasetLayers[i].id);
      }
    }
    if (addNullValues && depthLayer === 0) {
      const layer = await addLayer(license.id, undefined, undefined, undefined, undefined);
      const datasetLayer = await addDatasetLayer(dataset.id, layer.id, features[0]!.id, soilProperties[0]!.id);
      await addObservations([randomInRange(0, 100)], procedure.id, datasetLayer.id);
    }
    if (syntheticDataOptions.showProgress) {
      log.info(`Added depth layer ${depthLayer + 1}/${depthLayers}`);
    }
  }
  if (syntheticDataOptions.showProgress) {
    log.info(`Synthetic data creation complete. Dataset ID: ${dataset.id}`);
  }
  return { dataset, features, soilProperties, procedure };
};

export interface SyntheticIngestionDataset {
  dataset: DatasetEntity;
  file: FileEntity;
  dataMapping: DataMappingEntity;
  datasetFileMapping: DatasetFileMappingEntity;
}

export const addSyntheticIngestionData = async (syntheticIngestionDataOptions): Promise<SyntheticIngestionDataset> => {
  const { id, spatial_extent, columnMapping } = syntheticIngestionDataOptions;
  assert(spatial_extent.length === 4, 'spatial_extent must be an array of 4 numbers [minX, minY, maxX, maxY]');
  assert(typeof columnMapping === 'object', 'columnMapping must be a non-empty object');
  const dataset = await addDataset(`test_dataset_${id}`, spatial_extent);
  dataset.status = IngestionStatus.PENDING;
  await dataset.save();
  const category = await addCategory(`test_category_${id}`);
  await addLicense(`test_license_raw_data_${id}`);
  const file = await addFile(`test_file_${id}`);
  file.status = IngestionStatus.STAGED;
  await file.save();
  const createdDataMapping: object = {};

  for (const [field, mapping] of Object.entries(columnMapping)) {
    if (typeof mapping === 'string' || mapping instanceof String || field === 'drop_records') {
      // metadata fields
      createdDataMapping[field] = mapping;
    } else if (typeof mapping === 'object') {
      const props = mapping as PropertyInfo;
      const soilProperty = await addSoilProperty(props.property_name, category.id, props.standard_unit, props.classes);
      const createdMapping: PropertyMapping = { property_id: soilProperty.slug };
      if (props.procedure_name) {
        const procedure = await addProcedure(props.procedure_name);
        createdMapping.procedure_id = procedure.slug;
      }
      if (props.conversion_formula) {
        const unitConversion = await addUnitConversion(soilProperty.id, props.original_unit, props.conversion_formula);
        createdMapping.conversion_id = unitConversion.slug;
      }
      if (props.max_val) {
        createdMapping.max_val = props.max_val;
      }
      if (props.min_val) {
        createdMapping.min_val = props.min_val;
      }

      createdDataMapping[field] = createdMapping;
    }
  }

  const dataMapping = await addDataMapping(createdDataMapping);
  const datasetFileMapping = await addDatasetFileMapping(dataset.id, dataMapping.id);
  datasetFileMapping.file_id = file.id;
  await datasetFileMapping.save();

  if (syntheticIngestionDataOptions.createTable) {
    // Load raw data sample
    const sqlFile = path.join(__dirname, '..', '..', 'tests', 'assets', 'raw_data', 'raw_data_insert.sql');
    const sqlTemplate = fs.readFileSync(sqlFile, 'utf8');
    let sql = sqlTemplate.replace(/{{table}}/g, getRawTableName(file.id));
    if (syntheticIngestionDataOptions.tableRows) {
      sql = sql.replace(/{{limit}}/g, syntheticIngestionDataOptions.tableRows);
    }
    const dataSource = await getDataSource();
    await dataSource.query(sql);
  }

  if (syntheticIngestionDataOptions.showProgress) {
    log.info(`Synthetic ingestion data creation complete. Dataset ID: ${dataset.id}`);
  }
  return { dataset, file, dataMapping, datasetFileMapping };
};

export const addSyntheticIngestionFile = async (
  dataset: DatasetEntity,
  dataMapping: DataMappingEntity,
  name: string,
  tableRows: string | number = 'ALL',
): Promise<{ file: FileEntity; datasetFileMapping: DatasetFileMappingEntity }> => {
  const file = await addFile(name);
  file.status = IngestionStatus.STAGED;
  await file.save();

  const datasetFileMapping = await addDatasetFileMapping(dataset.id, dataMapping.id);
  datasetFileMapping.file_id = file.id;
  await datasetFileMapping.save();

  const sqlFile = path.join(__dirname, '..', '..', 'tests', 'assets', 'raw_data', 'raw_data_insert.sql');
  const sqlTemplate = fs.readFileSync(sqlFile, 'utf8');
  const sql = sqlTemplate.replace(/{{table}}/g, getRawTableName(file.id)).replace(/{{limit}}/g, String(tableRows));
  const dataSource = await getDataSource();
  await dataSource.query(sql);

  return { file, datasetFileMapping };
};

export interface DataCount {
  n_features: number;
  n_layers: number;
  n_dataset_layers: number;
  n_observations: number;
}

export const getLoadedDataCount = async (datasetId?: string): Promise<DataCount> => {
  const entityManager = await getEntityManager();
  const featureRepo = entityManager.getRepository(FeatureEntity);
  const layerRepo = entityManager.getRepository(LayerEntity);
  const datasetLayerRepo = entityManager.getRepository(DatasetLayerEntity);
  const observationRepo = entityManager.getRepository(ObservationEntity);
  let n_dataset_layers = 0;
  let n_features = 0;
  let n_layers = 0;
  let n_observations = 0;
  if (datasetId !== undefined) {
    n_dataset_layers = await datasetLayerRepo.count({ where: { dataset_id: datasetId } });
    n_features = await featureRepo
      .createQueryBuilder('f')
      .innerJoin('dataset_layers', 'dl', 'dl.feature_id = f.id')
      .where('dl.dataset_id = :datasetId', { datasetId })
      .distinct(true)
      .getCount();
    n_layers = await layerRepo
      .createQueryBuilder('l')
      .innerJoin('dataset_layers', 'dl', 'dl.layer_id = l.id')
      .where('dl.dataset_id = :datasetId', { datasetId })
      .distinct(true)
      .getCount();
    n_observations = await observationRepo
      .createQueryBuilder('o')
      .innerJoin('o.dataset_layer', 'dl')
      .where('dl.dataset_id = :datasetId', { datasetId })
      .getCount();
  } else {
    n_dataset_layers = await datasetLayerRepo.count();
    n_features = await featureRepo.count();
    n_layers = await layerRepo.count();
    n_observations = await observationRepo.count();
  }
  const result: DataCount = {
    n_features,
    n_layers,
    n_dataset_layers,
    n_observations,
  };
  return result;
};

/**
 * Ingests one band of a raster fixture.
 *
 * A Raster Ingest no longer creates the dataset, file or soil property it references — those are
 * a Raster Load's responsibility (docs/adr/0018) — so this helper sets them up first. Depths and
 * reference periods are passed into the ingest rather than patched onto the layer afterwards.
 *
 * Note `(file_id, band)` is unique: two calls with the same tif and band update one layer rather
 * than producing siblings. Pass a different `tifPath` (or `band`) for a second, distinct layer.
 */

/**
 * Directory with the default raster fixture.
 */
const rasterAssetsDir = (): string =>
  process.env['SOILHIVE_TEST_ASSETS']
    ? path.join(process.env['SOILHIVE_TEST_ASSETS']!, 'raster')
    : path.join(__dirname, '../../tests/assets/raster');

const DEFAULT_RASTER_FIXTURE = 'sol_ph.h2o_usda.4c1a2a_m_250m_b0..0cm_1950..2017_v0.2_250.tif';

export const addRasterData = async (
  tifPath?: string,
  options?: {
    dataset?: string;
    soilProperty?: string;
    soilPropertyCategory?: string;
    band?: number;
    layerFields?: {
      min_depth?: number | null;
      max_depth?: number | null;
      reference_period_start?: string | null;
      reference_period_stop?: string | null;
      laboratoryMethod?: string | null;
      isCategorical?: boolean;
    };
    visibility?: 'public' | 'private';
    dataset_status?: IngestionStatus;
  },
): Promise<RasterLayerEntity> => {
  const input = path.resolve(tifPath ?? path.join(rasterAssetsDir(), DEFAULT_RASTER_FIXTURE));
  const datasetName = options?.dataset ?? 'test-ds';
  const propertyName = options?.soilProperty ?? 'Organic Carbon Stock';
  const categoryName = options?.soilPropertyCategory ?? 'Chemical';
  const band = options?.band ?? 1;

  const dataSource = await getDataSource();
  const repo = dataSource.getRepository(RasterLayerEntity);
  const datasetRepo = dataSource.getRepository(DatasetEntity);
  const fileRepo = dataSource.getRepository(FileEntity);
  const propertyRepo = dataSource.getRepository(SoilPropertyEntity);
  const categoryRepo = dataSource.getRepository(SoilPropertyCategoryEntity);

  let dataset = await datasetRepo.findOneBy({ name: datasetName });
  if (!dataset) {
    dataset = await addDataset(datasetName, [-180, -90, 180, 90], GISDataType.RASTER);
  }

  let property = await propertyRepo.findOneBy({ property_name: propertyName });
  if (!property) {
    const category = (await categoryRepo.findOneBy({ category_name: categoryName })) ?? (await addCategory(categoryName));
    property = await addSoilProperty(propertyName, category.id);
  }

  let file = await fileRepo.findOneBy({ file_path: input });
  if (!file) {
    file = await fileRepo.save(
      fileRepo.create({ name: path.basename(input), file_path: input, created_by: 'tests', status: IngestionStatus.LOADED }),
    );
  }

  let procedureSlug: string | null = null;
  if (options?.layerFields?.laboratoryMethod != null) {
    const vocabulary = await addVocabulary(options.layerFields.laboratoryMethod, VocabularyType.LABORATORY_METHOD);
    const procedureRepo = dataSource.getRepository(ProcedureEntity);
    const procedure = await procedureRepo.save(procedureRepo.create({ laboratory_method_id: vocabulary.id }));
    procedureSlug = (await procedureRepo.findOneByOrFail({ id: procedure.id })).slug;
  }

  const rasterLayerId = await ingestRaster({
    fileId: file.id,
    band,
    datasetId: dataset.id,
    soilPropertySlug: property.slug,
    minDepth: options?.layerFields?.min_depth ?? null,
    maxDepth: options?.layerFields?.max_depth ?? null,
    referencePeriodStart: options?.layerFields?.reference_period_start ?? null,
    referencePeriodStop: options?.layerFields?.reference_period_stop ?? null,
    procedureSlug,
    isCategorical: options?.layerFields?.isCategorical ?? false,
  });

  if (options?.visibility) {
    dataset.visibility = options.visibility;
    await dataset.save();
  }
  if (options?.dataset_status) {
    dataset.status = options.dataset_status;
    await dataset.save();
  }

  return await repo.findOneOrFail({
    where: { id: rasterLayerId },
    relations: { file: true, dataset: true, soil_property: true },
  });
};

export const addSyntheticIngestionDataManyCols = async (): Promise<{ datasetId: string; fileId: string; dataMappingId: string }> => {
  const dataset = await addDataset('test_dataset_nematodes', [-180, -90, 180, 90]);
  dataset.status = IngestionStatus.PENDING;
  await dataset.save();
  const category = await addCategory('test_dataset_nematodes');
  const file = await addFile('test_file_nematodes');
  file.status = IngestionStatus.STAGED;
  await file.save();

  const soilProps = ['nembact', 'nemfungi', 'nemherbi', 'nemomni', 'nempred', 'nemunidentified', 'nemtot'];
  for (const sp of soilProps) {
    const soilProperty = await addSoilProperty(sp, category.id, 'n/100g');
    await addUnitConversion(soilProperty.id, 'n/100g', 'x');
  }
  // Load procedures, raw data sample, data_mapping
  const sqlFile = path.join(__dirname, '..', '..', 'tests', 'assets', 'raw_data', 'raw_data_84col_insert.sql');
  const sqlTemplate = fs.readFileSync(sqlFile, 'utf8');
  let sql = sqlTemplate.replace(/{{table}}/g, getRawTableName(file.id));
  sql = sql.replace(/{{datasetId}}/g, dataset.id);
  sql = sql.replace(/{{fileId}}/g, file.id);
  const dataSource = await getDataSource();
  await dataSource.query(sql);
  const [mapping] = await dataSource.query(`SELECT data_mapping_id FROM dataset_file_mappings WHERE dataset_id = $1 AND file_id = $2`, [
    dataset.id,
    file.id,
  ]);

  return { datasetId: dataset.id, fileId: file.id, dataMappingId: mapping.data_mapping_id };
};

export const linkMapping = async (fileEntity: FileEntity, mappingBody: Record<string, unknown>, datasetId?: string): Promise<void> => {
  const targetDatasetId = datasetId ?? (await addDataset(`mapping-${fileEntity.id}`, [0, 0, 30, 60])).id;
  const dataMapping = await addDataMapping(mappingBody);
  const dfm = await addDatasetFileMapping(targetDatasetId, dataMapping.id);
  dfm.file_id = fileEntity.id;
  await dfm.save();
};
