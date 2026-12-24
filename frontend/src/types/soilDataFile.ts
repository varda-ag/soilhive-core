import type { FileRasterBandDescriptor, Georeference } from './backend';

export interface SoilDataFile {
  id: string; // Populated from POST /files response
  file: File | null;
  name: string;
  sizeBytes?: number; // Its own size when it comes from a ZIP: `file` is then the ZIP
  progress: number;
  crs: string | null; // What the user typed or chose in this visit: null when untouched, '' once erased
  inferredCrs?: string | null; // Inferred from the backend response after upload
  suppliedCrs?: string; // A CRS the user chose earlier, as the backend holds it; unlike inferredCrs it stays editable
  pendingCrs?: string; // The choice being saved, '' for a removal; undefined when none is
  hasCustomCrs?: boolean; // File has CRS without an EPSG code
  error?: string | null;
  fieldNames?: string[];
  missingFields?: string[];
  extraFields?: string[];
  isRaster?: boolean;
  rasterBands?: FileRasterBandDescriptor[];
  georeferenceWgs84?: Georeference; // Where the file sits on a map, once its CRS is known
  isUngeoreferencedRaster?: boolean; // A raster no CRS can place: it has no geotransform
  isLoaded?: boolean; // Already loaded into the dataset: a vector one can't be removed, a raster one leaves with its layers
}
