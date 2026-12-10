import { renderHook, act } from '@testing-library/react';
import { useLicenseFilters } from 'hooks/useLicenseFilters';
import useAvailability from 'hooks/useAvailability';
import { useApiQuery } from 'hooks/useApiQuery';
import { trackMapFilterChange } from 'utilities/analytics';
import type { FilterCriteria } from 'types/backend';

jest.mock('hooks/useAvailability', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));

jest.mock('utilities/analytics', () => ({ trackMapFilterChange: jest.fn() }));

const useAvailabilityMock = useAvailability as jest.MockedFunction<typeof useAvailability>;
const useApiQueryMock = useApiQuery as jest.MockedFunction<typeof useApiQuery>;

const LICENSES = [
  { id: 'cc-by-4-0', name: 'CC BY 4.0', full_name: 'Attribution 4.0 International', url: 'https://creativecommons.org/licenses/by/4.0/' },
  { id: 'cc0-1-0', name: 'CC0 1.0', full_name: 'CC0 1.0 Universal', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  { id: 'own-terms', name: 'Own terms', full_name: '', url: '' },
];

const DATASETS = [
  { id: 'ds-1', data_type: 'point', visibility: 'public', licenses: ['cc-by-4-0', 'own-terms'] },
  { id: 'ds-2', data_type: 'raster', visibility: 'private', licenses: ['cc0-1-0', 'cc-by-4-0'] },
  { id: 'ds-3', data_type: 'polygonal', visibility: 'public', licenses: [] },
];

function mockAvailability(overrides = {}) {
  const value = {
    datasetFilters: {},
    setDatasetFilters: jest.fn(),
    geometryFilterResults: { datasets: DATASETS, raster_filters: {} },
    datasetFrontendFilters: { type: [], visibility: [] },
    isCoverageLoading: false,
    ...overrides,
  };
  useAvailabilityMock.mockReturnValue(value as any);
  return value;
}

describe('useLicenseFilters', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useApiQueryMock.mockReturnValue({ data: LICENSES, isLoading: false } as any);
  });

  describe('availableOptions', () => {
    it('lists the area licenses once each, with their name, full name and link, by label', () => {
      mockAvailability();

      const { result } = renderHook(() => useLicenseFilters());

      expect(result.current.availableOptions).toEqual([
        {
          id: 'cc-by-4-0',
          name: 'CC BY 4.0',
          label: 'CC BY 4.0 Attribution 4.0 International',
          url: 'https://creativecommons.org/licenses/by/4.0/',
        },
        { id: 'cc0-1-0', name: 'CC0 1.0', label: 'CC0 1.0 CC0 1.0 Universal', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
        { id: 'own-terms', name: 'Own terms', label: 'Own terms', url: undefined },
      ]);
    });

    it('keeps only the licenses of the Data type and Data access picked', () => {
      mockAvailability({ datasetFrontendFilters: { type: ['raster'], visibility: ['private'] } });

      const { result } = renderHook(() => useLicenseFilters());

      expect(result.current.availableOptions.map(option => option.id)).toEqual(['cc-by-4-0', 'cc0-1-0']);
    });

    it('labels a license missing from /licenses by its id, with no link', () => {
      mockAvailability({ geometryFilterResults: { datasets: [{ ...DATASETS[0], licenses: ['unknown-license'] }] } });

      const { result } = renderHook(() => useLicenseFilters());

      expect(result.current.availableOptions).toEqual([{ id: 'unknown-license', name: 'unknown-license', label: 'unknown-license' }]);
    });

    it('offers none and says so once coverage has no license', () => {
      mockAvailability({ geometryFilterResults: { datasets: [DATASETS[2]] } });

      const { result } = renderHook(() => useLicenseFilters());

      expect(result.current.availableOptions).toEqual([]);
      expect(result.current.hasNoOptions).toBe(true);
    });

    it('is loading, not empty, while coverage loads', () => {
      mockAvailability({ geometryFilterResults: undefined, isCoverageLoading: true });

      const { result } = renderHook(() => useLicenseFilters());

      expect(result.current.isLoading).toBe(true);
      expect(result.current.hasNoOptions).toBe(false);
    });

    it('is loading while the licenses load', () => {
      mockAvailability();
      useApiQueryMock.mockReturnValue({ data: undefined, isLoading: true } as any);

      const { result } = renderHook(() => useLicenseFilters());

      expect(result.current.isLoading).toBe(true);
    });
  });

  describe('pillSelections', () => {
    it('shows a pill per license in the Filter, greyed out when the area no longer offers it', () => {
      mockAvailability({
        datasetFilters: { licenses: ['cc-by-4-0', 'cc-by-nc-4-0'] },
        geometryFilterResults: { datasets: [DATASETS[0]] },
      });

      const { result } = renderHook(() => useLicenseFilters());

      expect(result.current.selectedIds).toEqual(['cc-by-4-0', 'cc-by-nc-4-0']);
      expect(result.current.pillSelections).toEqual([
        { id: 'cc-by-4-0', label: 'CC BY 4.0 Attribution 4.0 International', disabled: false },
        { id: 'cc-by-nc-4-0', label: 'cc-by-nc-4-0', disabled: true },
      ]);
      expect(result.current.hasUnavailableLicenseSelected).toBe(true);
    });

    it('greys out no pill while coverage loads', () => {
      mockAvailability({ datasetFilters: { licenses: ['cc-by-4-0'] }, geometryFilterResults: undefined, isCoverageLoading: true });

      const { result } = renderHook(() => useLicenseFilters());

      expect(result.current.pillSelections[0].disabled).toBe(false);
      expect(result.current.hasUnavailableLicenseSelected).toBe(false);
    });
  });

  describe('handleOnChange', () => {
    const applyUpdate = (setDatasetFilters: jest.Mock, prev: FilterCriteria) => setDatasetFilters.mock.calls[0][0](prev);

    it('puts the licenses picked in the Filter and tracks them by name', () => {
      const { setDatasetFilters } = mockAvailability({ datasetFilters: { licenses: ['cc-by-4-0'] } });

      const { result } = renderHook(() => useLicenseFilters());
      act(() => result.current.handleOnChange(['cc-by-4-0', 'cc0-1-0']));

      expect(applyUpdate(setDatasetFilters, { soil_properties: ['ph'], licenses: ['cc-by-4-0'] })).toEqual({
        soil_properties: ['ph'],
        licenses: ['cc-by-4-0', 'cc0-1-0'],
      });
      expect(trackMapFilterChange).toHaveBeenCalledWith('data_license', ['CC BY 4.0'], ['CC BY 4.0', 'CC0 1.0']);
    });

    it('removes the criterion when none is left', () => {
      const { setDatasetFilters } = mockAvailability({ datasetFilters: { licenses: ['cc-by-4-0'] } });

      const { result } = renderHook(() => useLicenseFilters());
      act(() => result.current.handleOnChange([]));

      expect(applyUpdate(setDatasetFilters, { soil_properties: ['ph'], licenses: ['cc-by-4-0'] })).toStrictEqual({
        soil_properties: ['ph'],
      });
    });

    it('drops the license of a removed pill', () => {
      const { setDatasetFilters } = mockAvailability({ datasetFilters: { licenses: ['cc-by-4-0', 'cc0-1-0'] } });

      const { result } = renderHook(() => useLicenseFilters());
      act(() => result.current.handlePillRemove('cc-by-4-0'));

      expect(applyUpdate(setDatasetFilters, { licenses: ['cc-by-4-0', 'cc0-1-0'] })).toEqual({ licenses: ['cc0-1-0'] });
      expect(trackMapFilterChange).toHaveBeenCalledWith('data_license', ['CC BY 4.0', 'CC0 1.0'], ['CC0 1.0']);
    });
  });
});
