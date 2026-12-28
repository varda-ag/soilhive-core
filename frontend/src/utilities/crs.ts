import type { SoilDataFile } from '../types/soilDataFile';

/**
 * Whether a file declares a coordinate system that names no EPSG code — a custom projection, or
 * one written without an authority. This matters only for rasters.
 */
export function hasCustomCrs(metadata: { epsg?: number | null; wkt?: string | null } | null | undefined): boolean {
  return !!metadata?.wkt && !metadata.epsg;
}

/** The EPSG code of an "EPSG:<code>" or "EPSG:<code> - <name>" value. */
export function epsgCode(crs: string | null | undefined): number | undefined {
  const code = crs?.match(/^EPSG:(\d+)/)?.[1];
  return code === undefined ? undefined : Number(code);
}

/** Whether the code chosen for a file is not the one the backend holds: its save is still to be made, running, or failed. */
export function isUnsavedCrs({ crs, inferredCrs, suppliedCrs }: Pick<SoilDataFile, 'crs' | 'inferredCrs' | 'suppliedCrs'>): boolean {
  const epsg = epsgCode(crs);
  return epsg !== undefined && ![inferredCrs, suppliedCrs].includes(`EPSG:${epsg}`);
}

/** The file as its row shows it: without a CRS being removed, and on the map only where the CRS in the field puts it. */
export function withShownCrs(file: SoilDataFile): SoilDataFile {
  return {
    ...file,
    suppliedCrs: file.pendingCrs === '' ? undefined : file.suppliedCrs,
    georeferenceWgs84: file.pendingCrs !== undefined || isUnsavedCrs(file) ? undefined : file.georeferenceWgs84,
  };
}
