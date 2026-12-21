import { useMutation } from '@tanstack/react-query';
import type { BackendStoredDataFilter } from 'types/backend';
import { useRequest } from '../api-client';
import { BACKEND_BASE_URL } from '../configuration/api';
import { downloadFile } from '../utilities/download';

// Downloads a Saved Search's area, the geometries of its full Filter, as a GeoJSON file named after
// it, as the map's area info card downloads a selection. No toast: the caller says what went wrong.
export function useSavedSearchGeoJsonDownload() {
  const { request } = useRequest<BackendStoredDataFilter>();

  return useMutation({
    mutationFn: async ({ name, filterId }: { name: string; filterId: string }) => {
      const stored = await request({
        url: `${BACKEND_BASE_URL}/data-filters/${encodeURIComponent(filterId)}`,
        method: 'GET',
        showErrorNotification: false,
      });
      if (!stored) throw new Error(`Filter ${filterId} not found`);

      const featureCollection: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: stored.filter.geometries.map(geometry => ({ type: 'Feature', geometry, properties: {} })),
      };
      const url = URL.createObjectURL(new Blob([JSON.stringify(featureCollection, null, 2)], { type: 'application/geo+json' }));
      downloadFile(url, `${name}.geojson`);
      URL.revokeObjectURL(url);
    },
  });
}
