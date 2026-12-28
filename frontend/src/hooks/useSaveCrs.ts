import { useCallback, useRef } from 'react';
import { epsgCode, hasCustomCrs } from '../utilities/crs';
import type { SoilDataFile } from '../types/soilDataFile';
import type { FileDescriptor } from 'types/backend';

/**
 * Saves the CRS chosen for a file, or removes the saved one when `crs` is empty. `suppliedCrs` and
 * `georeferenceWgs84` change only once the backend has answered, so they always say what it holds:
 * see `withShownCrs` for what to show in the meantime.
 */
export function useSaveCrs(
  request: (id: string, epsg: number | null) => Promise<FileDescriptor | null>,
  updateFile: (id: string, updates: Partial<SoilDataFile>) => void,
) {
  const latestChoice = useRef<Record<string, number>>({});
  const unfinishedSaves = useRef<Record<string, Promise<boolean>>>({}); // By file id

  // Resolves false when it fails, which `request` has already notified
  const saveCrs = useCallback(
    (id: string, crs: string): Promise<boolean> => {
      const epsg = crs === '' ? null : epsgCode(crs);
      if (epsg === undefined) return Promise.resolve(true);
      const choice = (latestChoice.current[id] ?? 0) + 1;
      latestChoice.current[id] = choice;
      const isLatest = () => latestChoice.current[id] === choice;
      updateFile(id, { crs, pendingCrs: crs });

      const save = async () => {
        if (!isLatest()) return true;
        try {
          const metadata = (await request(id, epsg))?.metadata;
          // With the chosen CRS removed, the one read from the file, if any, is back
          const isInferredBack = epsg === null && (!!metadata?.epsg || hasCustomCrs(metadata));
          updateFile(id, {
            suppliedCrs: epsg === null ? undefined : `EPSG:${epsg}`,
            georeferenceWgs84: metadata?.georeference_wgs84,
            // A later choice still has to be saved, and the field shows that one
            ...(isLatest() && { pendingCrs: undefined }),
            ...(isLatest() &&
              isInferredBack && {
                crs: null,
                inferredCrs: metadata?.epsg ? `EPSG:${metadata.epsg}` : undefined,
                hasCustomCrs: hasCustomCrs(metadata),
              }),
          });
          return true;
        } catch {
          // A failed removal shows the saved CRS again; a failed choice stays in the field
          if (isLatest()) updateFile(id, { pendingCrs: undefined, ...(epsg === null && { crs: null }) });
          return false;
        }
      };

      // One request at a time per file, so that the last choice is also the last one stored
      const saving = unfinishedSaves.current[id]?.then(save) ?? save();
      unfinishedSaves.current[id] = saving;
      saving.then(() => {
        if (unfinishedSaves.current[id] === saving) delete unfinishedSaves.current[id];
      });
      return saving;
    },
    [request, updateFile],
  );

  /** Waits for the saves still running. Resolves false when one of them fails. */
  const finishCrsSaves = useCallback(async () => (await Promise.all(Object.values(unfinishedSaves.current))).every(Boolean), []);

  return { saveCrs, finishCrsSaves };
}
