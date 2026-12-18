import { useTranslation } from 'react-i18next';
import type { SoilhiveMapSelectionType } from 'components/Map/SoilhiveMapSelectionChangeEvent';
import { areaName } from '../domain/mapDescription';
import useAvailability from './useAvailability';
import useAvailabilityMap from './useAvailabilityMap';
import { useFilterDescription } from './useFilterDescription';

/** The Area name; `selectionType` is undefined when nothing is selected. */
export function useAreaName(selectionType: SoilhiveMapSelectionType | undefined, locationName: string | undefined): string {
  const { t } = useTranslation('common');
  return areaName(key => t(key), selectionType, locationName);
}

/** Home's Area name and Filter description, the description undefined until its names load. */
export function useMapDescription(): { areaName: string; filterDescription: string | undefined } {
  const { selection, selectionType, locationName } = useAvailabilityMap();
  const { datasetFilters } = useAvailability();
  // With nothing selected the map still reports a type (drawn-polygon, for the view)
  const area = useAreaName(selection.features.length > 0 ? selectionType : undefined, locationName);
  return { areaName: area, filterDescription: useFilterDescription(datasetFilters) };
}
