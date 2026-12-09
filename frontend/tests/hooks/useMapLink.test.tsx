import { renderHook } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router';
import useAvailability from 'hooks/useAvailability';
import useAvailabilityMap from 'hooks/useAvailabilityMap';
import useTheme from 'hooks/useTheme';
import { useMapLinkPath, useMapLinkSearch, useMapLinkWriter } from 'hooks/useMapLink';

jest.mock('react-router', () => ({
  useLocation: jest.fn(),
  useNavigate: jest.fn(),
}));
jest.mock('hooks/useAvailability', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useAvailabilityMap', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useTheme', () => ({ __esModule: true, default: jest.fn() }));

const initialBbox = [-20, -40, 60, 40];
const emptySelection = { type: 'FeatureCollection', features: [] };
const shape = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [] }, properties: {} };

// The theme's starting view
const startingMap = { selection: emptySelection, boundingBox: initialBbox, selectionType: 'drawn-polygon', isDaiEnabled: true };
const startingAvailability = {
  filterId: 'full-id',
  coverageFilterId: 'coverage-id',
  isLoadingFilterId: false,
  isLoadingPartialFilter: false,
  datasetFilters: { raster_filters: undefined },
  selectedDatasets: [],
  isAllSelected: false,
  searchValue: '',
};

const given = (map: object = {}, availability: object = {}) => {
  (useAvailabilityMap as jest.Mock).mockReturnValue({ ...startingMap, ...map });
  (useAvailability as jest.Mock).mockReturnValue({ ...startingAvailability, ...availability });
};

describe('useMapLink', () => {
  const navigate = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useTheme as jest.Mock).mockReturnValue({ themeConfig: { initialBbox, daiConfig: { isEnabled: true, defaultValue: true } } });
    (useNavigate as jest.Mock).mockReturnValue(navigate);
    (useLocation as jest.Mock).mockReturnValue({ search: '' });
    given();
  });

  describe('useMapLinkSearch', () => {
    it("is empty at the theme's starting view, so a plain / stays plain", () => {
      expect(renderHook(() => useMapLinkSearch()).result.current).toBe('');
    });

    it("is unknown while a Filter's id is", () => {
      given({}, { isLoadingFilterId: true, searchValue: 'soil' });
      expect(renderHook(() => useMapLinkSearch()).result.current).toBeUndefined();

      given({}, { coverageFilterId: undefined, searchValue: 'soil' });
      expect(renderHook(() => useMapLinkSearch()).result.current).toBeUndefined();
    });

    it('names the Filters, the camera and the list once the visitor has changed something', () => {
      given({ boundingBox: [1, 2, 3, 4] }, { selectedDatasets: ['a'] });

      expect(renderHook(() => useMapLinkSearch()).result.current).toBe(
        'filterId=full-id&coverageFilterId=coverage-id&bbox=1,2,3,4&datasets=a&coverageMap=true',
      );
    });

    it('names the kind of selection and its place only when something is selected', () => {
      given({ selection: { ...emptySelection, features: [shape] }, selectionType: 'country', locationName: 'Kenya' });

      expect(renderHook(() => useMapLinkSearch()).result.current).toContain('selectionType=country&locationName=Kenya');
    });

    it.each([
      ['criteria', {}, { datasetFilters: { soil_properties: ['ph'] } }],
      ['Select all', {}, { isAllSelected: true }],
      ['the Coverage map turned off', { isDaiEnabled: false }, {}],
    ])('is a Map link with %s', (_, map, availability) => {
      given(map, availability);

      expect(renderHook(() => useMapLinkSearch()).result.current).toMatch(/^filterId=full-id&/);
    });
  });

  describe('useMapLinkPath', () => {
    it("is Home's path with its Map link, or plain Home", () => {
      expect(renderHook(() => useMapLinkPath()).result.current).toBe('/');

      given({}, { searchValue: 'soil' });
      expect(renderHook(() => useMapLinkPath()).result.current).toBe(
        `/?filterId=full-id&coverageFilterId=coverage-id&bbox=-20,-40,60,40&search=soil&coverageMap=true`,
      );
    });
  });

  describe('useMapLinkWriter', () => {
    it('replaces the URL with the Map link, so Back still leaves Home', () => {
      given({}, { searchValue: 'soil' });

      renderHook(() => useMapLinkWriter());

      expect(navigate).toHaveBeenCalledWith(
        { search: '?filterId=full-id&coverageFilterId=coverage-id&bbox=-20,-40,60,40&search=soil&coverageMap=true' },
        { replace: true, preventScrollReset: true },
      );
    });

    it('leaves a URL that already is the Map link', () => {
      given({}, { searchValue: 'soil' });
      (useLocation as jest.Mock).mockReturnValue({
        search: '?filterId=full-id&coverageFilterId=coverage-id&bbox=-20,-40,60,40&search=soil&coverageMap=true',
      });

      renderHook(() => useMapLinkWriter());

      expect(navigate).not.toHaveBeenCalled();
    });

    it("waits for a Filter's id", () => {
      given({}, { isLoadingFilterId: true, searchValue: 'soil' });

      renderHook(() => useMapLinkWriter());

      expect(navigate).not.toHaveBeenCalled();
    });

    it('leaves params that are no Map link alone at the starting view', () => {
      (useLocation as jest.Mock).mockReturnValue({ search: '?utm_source=newsletter' });

      renderHook(() => useMapLinkWriter());

      expect(navigate).not.toHaveBeenCalled();
    });

    it('clears a Map link the page no longer shows, as after one that could not be opened', () => {
      (useLocation as jest.Mock).mockReturnValue({ search: '?filterId=gone&coverageFilterId=gone-too' });

      renderHook(() => useMapLinkWriter());

      expect(navigate).toHaveBeenCalledWith({ search: '' }, { replace: true, preventScrollReset: true });
    });
  });
});
