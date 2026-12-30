import * as path from 'path';
import { Polygon, MultiPolygon } from 'geojson';
import SoilDataStorage from '../../data-layer/SoilDataStorage';
import { JsonStorage } from '../../entities/JsonStorage';
import { RequestData } from '../../interfaces/RequestData';
import { SoilDataSample } from '../../interfaces/SoilDataSample';
import FileService from '../../services/FileService';
import FilterService from '../../services/FilterService';
import RasterFilterService from '../../services/RasterFilterService';
import SoilPropertyService from '../../services/SoilPropertyService';
import { generateExportPdf, RasterLayerPdfInfo } from './pdfGenerator';
import { GroupedRecords, soilSampleToExportRecord, VectorFileFormat, RasterFileFormat } from './types';
import { getEntities } from '../../utils/slugs';
import DatasetEntity from '../../entities/Dataset';
import { EntityType } from '../../types/data';
import { ExportJobParameters } from '../../interfaces/Job';
import { FilterCriteria, FilteredRasterLayer } from '../../interfaces/DatasetFilter';
import { RasterLayerAssetFile } from '../../interfaces/RasterLayer';
import { GISDataType } from '../../types/data';
import { getExportBatchSize } from '../../utils/utils';

const filterService = new FilterService();
const soilDataStorage = new SoilDataStorage();

export async function getTotalRecordsCount(requestData: RequestData, payload: ExportJobParameters): Promise<number> {
  const filter = await filterService.getFilterById(requestData, payload.filter_id);
  return await soilDataStorage.getSoilDataCount(requestData, filter, payload.dataset_ids);
}

/**
 * Fetch a batch of soil data samples
 * @param requestData - RequestData containing user and entity manager information
 * @param payload - Job payload
 * @param cursor - Pagination cursor (undefined for first batch)
 * @returns Array of soil data samples
 */
export async function fetchBatch(requestData: RequestData, payload: ExportJobParameters, cursor?: string): Promise<SoilDataSample[]> {
  const filter = await filterService.getFilterById(requestData, payload.filter_id);
  return await soilDataStorage.getSoilData(requestData, filter, payload.dataset_ids, getExportBatchSize(), cursor, undefined);
}

/**
 * Group batch records by property acronym
 * @param samples - Array of soil data samples
 * @returns Records grouped by property acronym
 */
export function groupByProperty(samples: SoilDataSample[]): GroupedRecords {
  const grouped: GroupedRecords = {};

  for (const sample of samples) {
    const propertyKey = sample.property_name.replace(/[^a-zA-Z0-9._-]/g, '_');

    if (!grouped[propertyKey]) {
      grouped[propertyKey] = [];
    }

    const exportRecord = soilSampleToExportRecord(sample);
    grouped[propertyKey].push(exportRecord);
  }

  return grouped;
}

async function getFilterString(requestData: RequestData, filterEntity: FilterCriteria): Promise<string | null> {
  const parts: string[] = [];

  if (filterEntity.min_sampling_date && filterEntity.max_sampling_date) {
    parts.push(`Sampling date: [${filterEntity.min_sampling_date}, ${filterEntity.max_sampling_date}]`);
  } else if (filterEntity.min_sampling_date) {
    parts.push(`Sampling date: from ${filterEntity.min_sampling_date}`);
  } else if (filterEntity.max_sampling_date) {
    parts.push(`Sampling date: to ${filterEntity.max_sampling_date}`);
  }

  if (filterEntity.min_depth && filterEntity.max_depth) {
    parts.push(`Depth: [${filterEntity.min_depth}, ${filterEntity.max_depth}] cm`);
  } else if (filterEntity.min_depth) {
    parts.push(`Depth: from ${filterEntity.min_depth} cm`);
  } else if (filterEntity.max_depth) {
    parts.push(`Depth: to ${filterEntity.max_depth} cm`);
  } else if (filterEntity.depth_ranges) {
    const ranges = filterEntity.depth_ranges.map(range => {
      if (range === null) return 'no depth range';
      return range.max_depth === null ? `deeper than ${range.min_depth} cm` : `${range.min_depth}-${range.max_depth} cm`;
    });
    parts.push(`Depth ranges: ${ranges.join(', ')} (version ${filterEntity.depth_range_set_id})`);
  }

  const horizons = filterEntity.horizons?.filter((h): h is string => h !== null && h !== undefined);
  if (horizons?.length) {
    parts.push(`Horizons: ${horizons.join(', ')}`);
  }

  if (filterEntity.soil_properties?.length) {
    const soilPropertyService = new SoilPropertyService();
    const properties = await soilPropertyService.getSoilPropertiesBySlug(requestData, filterEntity.soil_properties);
    parts.push(`Soil properties: ${properties.map(p => p.property_name).join(', ')}`);
  }

  if (filterEntity.raster_filters && Object.keys(filterEntity.raster_filters).length > 0) {
    const rasterFilterService = new RasterFilterService();
    const allRasterFilters = await rasterFilterService.getRasterFilters(requestData);
    const rasterFilterMap = new Map(allRasterFilters.map(rf => [rf.id, rf]));

    for (const [tableId, values] of Object.entries(filterEntity.raster_filters)) {
      const rasterFilter = rasterFilterMap.get(tableId);
      if (!rasterFilter?.mappings) continue;
      const { mappings } = rasterFilter;

      // Several values may share a label
      const labels = [...new Set(values.map(v => mappings[String(v)] ?? String(v)))];
      parts.push(`${rasterFilter.name}: ${labels.join(', ')}`);
    }
  }

  return parts.length > 0 ? parts.join('\n') : null;
}

/** `rasterLayers` are the Raster Layers the Export Bundle holds, for the readme's layer table. */
export async function createReadmeFile(
  requestData: RequestData,
  tempDir: string,
  payload: ExportJobParameters,
  rasterLayers: RasterLayerPdfInfo[] = [],
): Promise<void> {
  const readmePath = path.join(tempDir, 'Readme.pdf');

  const logo = await FileService.getLogo(requestData.entityManager.getRepository(JsonStorage));
  const logoBuffer: Buffer | null = logo?.buffer ?? null;

  const datasets = await getEntities(requestData, DatasetEntity, EntityType.DATASET, payload.dataset_ids);
  const datasetPdfInfo = datasets.map(ds => ({
    slug: ds.slug,
    name: ds.name,
    url: payload.public_metadata_urls ? payload.public_metadata_urls[ds.slug] : undefined,
    gis_datatype: ds.gis_datatype!,
  }));

  const filterEntity = await filterService.getDataFilterEntityById(requestData, payload.filter_id);
  const filter = await getFilterString(requestData, filterEntity.filter.parameters);

  const hasVector = datasetPdfInfo.some(ds => ds.gis_datatype !== GISDataType.RASTER);
  const hasRaster = datasetPdfInfo.some(ds => ds.gis_datatype === GISDataType.RASTER);

  const { vectorFormat } = validateFileFormats(payload.formats, hasVector, hasRaster);

  await generateExportPdf({
    outputPath: readmePath,
    datasets: datasetPdfInfo,
    filter,
    logoBuffer,
    fileFormat: vectorFormat ?? '',
    exportDate: new Date(),
    homepageUrl: payload.public_homepage_url,
    termsUrl: payload.public_terms_url,
    hasVector,
    hasRaster,
    rasterLayers,
  });
}

export async function getTotalLayersCount(requestData: RequestData, payload: ExportJobParameters): Promise<number> {
  if (!payload.dataset_ids?.length) return 0;
  const filter = await filterService.getFilterById(requestData, payload.filter_id);
  return await soilDataStorage.getRasterLayerCount(requestData, filter, payload.dataset_ids);
}

export async function fetchRasterLayers(
  requestData: RequestData,
  payload: ExportJobParameters,
): Promise<{ layers: FilteredRasterLayer[]; aoi: Polygon | MultiPolygon | null }> {
  if (!payload.dataset_ids?.length) return { layers: [], aoi: null };
  const filter = await filterService.getFilterById(requestData, payload.filter_id);
  const { layers, aoi } = await soilDataStorage.getRasterLayers(requestData, filter, payload.dataset_ids);
  return { layers, aoi };
}

/**
 * Batch-fetches the Raster Layer Assets for a set of exported raster layers, grouped by
 * raster_layer_id. No entitlement check here — the caller has already fetched these layers
 * via fetchRasterLayers, which enforces Capability.DOWNLOAD on the parent dataset.
 */
export async function fetchRasterLayerAssets(
  requestData: RequestData,
  rasterLayerIds: string[],
): Promise<Map<string, RasterLayerAssetFile[]>> {
  if (!rasterLayerIds.length) return new Map();
  return await soilDataStorage.getRasterLayerAssets(requestData, rasterLayerIds);
}

/**
 * Combines vector and raster export progress into a single percentage.
 *
 * Raster work scales with AOI area (more pixels per layer → more time), so the raster
 * contribution is weighted by `aoiAreaKm2`. Vector work scales with record count.
 * When only one type is present, its fraction is returned directly.
 */
export function computeCombinedProgress(
  vectorProcessed: number,
  totalVectorRecords: number,
  rasterProcessed: number,
  totalRasterLayers: number,
  aoiAreaKm2: number | null, // aoiAreaKm2 is not required if only vector data is requested
): number {
  const vectorFraction = totalVectorRecords > 0 ? vectorProcessed / totalVectorRecords : null;
  const rasterFraction = totalRasterLayers > 0 ? rasterProcessed / totalRasterLayers : null;

  if (vectorFraction === null && rasterFraction === null) return 0;
  if (vectorFraction === null) return Math.round(rasterFraction! * 100);
  if (rasterFraction === null) return Math.round(vectorFraction * 100);

  const vectorWeight = totalVectorRecords;
  const rasterWeight = totalRasterLayers * Math.max(aoiAreaKm2!, 1);

  return Math.round(((vectorFraction * vectorWeight + rasterFraction * rasterWeight) / (vectorWeight + rasterWeight)) * 100);
}

export function validateFileFormats(
  formats: string[],
  vectorRequested: boolean,
  rasterRequested: boolean,
): { vectorFormat: VectorFileFormat | null; rasterFormat: RasterFileFormat | null } {
  const validVectorFormats = Object.values(VectorFileFormat) as string[];
  const validRasterFormats = Object.values(RasterFileFormat) as string[];

  let vectorFormat: VectorFileFormat | null = null;
  let rasterFormat: RasterFileFormat | null = null;

  for (const fmt of formats) {
    if (!vectorFormat && validVectorFormats.includes(fmt)) vectorFormat = fmt as VectorFileFormat;
    if (!rasterFormat && validRasterFormats.includes(fmt)) rasterFormat = fmt as RasterFileFormat;
  }

  if (vectorRequested && !vectorFormat) {
    throw new Error(`No valid vector format in [${formats.join(', ')}]. Valid: ${validVectorFormats.join(', ')}`);
  }

  // GPKG appears in both enums; if the user picked 'gpkg' it covers raster too.
  // For any other vector-only format, default raster to TIFF.
  if (rasterRequested && !rasterFormat) {
    rasterFormat = RasterFileFormat.TIFF;
  }

  return { vectorFormat, rasterFormat };
}
