import { useCallback, useMemo } from 'react';
import useAvailability from './useAvailability';
import { useApiQuery } from './useApiQuery';
import type { Selection } from 'components/UI/types';
import type { License } from 'types/backend';
import { matchesDataScope } from '../domain';
import { trackMapFilterChange } from 'utilities/analytics';

export type LicenseOption = {
  id: string;
  // The short name, e.g. "CC BY 4.0"
  name: string;
  // The short name and the full name, e.g. "CC BY 4.0 Attribution 4.0 International"
  label: string;
  url?: string;
};

export function useLicenseFilters() {
  const { datasetFilters, setDatasetFilters, geometryFilterResults, datasetFrontendFilters, isCoverageLoading } = useAvailability();

  const { data: allLicenses, isLoading: isLoadingLicenses } = useApiQuery<License[]>({
    endpoint: '/licenses',
    method: 'GET',
    queryKey: ['licenses'],
    enabled: true,
  });

  // A License's id is its slug, as in the coverage and the Filter
  const licensesById = useMemo(() => new Map(allLicenses?.map(license => [license.id, license]) ?? []), [allLicenses]);

  const optionOf = useCallback(
    (id: string): LicenseOption => {
      const license = licensesById.get(id);
      const name = license?.name || id;
      return { id, name, label: [name, license?.full_name].filter(Boolean).join(' '), url: license?.url || undefined };
    },
    [licensesById],
  );

  // The area's licenses whatever the other criteria, as for soil properties, in the Data type and Data access picked
  const availableOptions = useMemo((): LicenseOption[] => {
    const ids = new Set<string>();
    geometryFilterResults?.datasets
      .filter(dataset => matchesDataScope(dataset.data_type, dataset.visibility, datasetFrontendFilters))
      .forEach(dataset => dataset.licenses?.forEach(id => ids.add(id)));
    return [...ids].map(optionOf).sort((a, b) => a.label.localeCompare(b.label));
  }, [geometryFilterResults, datasetFrontendFilters, optionOf]);

  const selectedIds = useMemo(() => datasetFilters.licenses ?? [], [datasetFilters.licenses]);

  const pillSelections = useMemo((): Selection[] => {
    const availableIds = new Set(availableOptions.map(option => option.id));
    return selectedIds.map(id => ({ id, label: optionOf(id).label, disabled: !isCoverageLoading && !availableIds.has(id) }));
  }, [selectedIds, availableOptions, optionOf, isCoverageLoading]);

  const hasUnavailableLicenseSelected = pillSelections.some(pill => pill.disabled);

  const handleOnChange = useCallback(
    (nextIds: string[]) => {
      const namesOf = (ids: string[]) => ids.map(id => optionOf(id).name);
      trackMapFilterChange('data_license', namesOf(selectedIds), namesOf(nextIds));
      setDatasetFilters(prevFilters => {
        // No key when none is picked: [] would match nothing server-side
        const next = { ...prevFilters };
        delete next.licenses;
        if (nextIds.length > 0) next.licenses = nextIds;
        return next;
      });
    },
    [optionOf, selectedIds, setDatasetFilters],
  );

  const handlePillRemove = useCallback(
    (id: string) => handleOnChange(selectedIds.filter(selectedId => selectedId !== id)),
    [handleOnChange, selectedIds],
  );

  return {
    // Coverage is fetched again on each pick, and the options come from it
    isLoading: isCoverageLoading || isLoadingLicenses,
    hasNoOptions: !isCoverageLoading && availableOptions.length === 0,
    availableOptions,
    selectedIds,
    pillSelections,
    hasUnavailableLicenseSelected,
    handleOnChange,
    handlePillRemove,
  };
}
