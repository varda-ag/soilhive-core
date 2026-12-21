import { renderHook } from '@testing-library/react';
import { useCurrentSearch } from 'hooks/useCurrentSearch';
import useAvailabilityMap from 'hooks/useAvailabilityMap';
import { useMapDescription } from 'hooks/useMapDescription';
import { useMapLinkSearch } from 'hooks/useMapLink';
import { useSavedSearches } from 'hooks/useSavedSearches';

jest.mock('hooks/useAvailabilityMap', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useMapDescription', () => ({ useMapDescription: jest.fn() }));
jest.mock('hooks/useMapLink', () => ({ useMapLinkSearch: jest.fn() }));
jest.mock('hooks/useSavedSearches', () => ({ useSavedSearches: jest.fn() }));

const LINK = 'filterId=full-id&coverageFilterId=coverage-id&bbox=35,-1,37,1&selectionType=drawn-polygon&coverageMap=true';
const selection = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: null, properties: {} }] };
const noSelection = { type: 'FeatureCollection', features: [] };
const savedOf = (filterId: string) => ({
  id: `saved-${filterId}`,
  name: 'Mine',
  show_in_filter_panel: true,
  map_link: { filter_id: filterId, coverage_filter_id: 'coverage-id', bbox: [0, 0, 1, 1], selection_type: 'country' },
  area_m2: 5,
  parameters: {},
  created_at: '',
  updated_at: '',
});
const saved = savedOf('full-id');

describe('useCurrentSearch', () => {
  beforeEach(() => {
    (useAvailabilityMap as jest.Mock).mockReturnValue({ selection });
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'My polygon', filterDescription: 'pH, Trees' });
    (useMapLinkSearch as jest.Mock).mockReturnValue(LINK);
    (useSavedSearches as jest.Mock).mockReturnValue({ data: [] });
  });

  it('is the map search as it would be saved, named by its area and Filter description', () => {
    const { result } = renderHook(() => useCurrentSearch());

    expect(result.current).toEqual({ mapLink: LINK, summary: 'My polygon, pH, Trees', savedSearch: undefined });
  });

  it('is named by its area alone when nothing is picked', () => {
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'France', filterDescription: '' });

    expect(renderHook(() => useCurrentSearch()).result.current.summary).toBe('France');
  });

  it('has no name yet while the Filter description loads', () => {
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'My polygon', filterDescription: undefined });

    expect(renderHook(() => useCurrentSearch()).result.current.summary).toBeUndefined();
  });

  it('has an empty name with nothing selected: the map view is not named', () => {
    (useAvailabilityMap as jest.Mock).mockReturnValue({ selection: noSelection });
    (useMapDescription as jest.Mock).mockReturnValue({ areaName: 'Map view', filterDescription: 'pH' });

    expect(renderHook(() => useCurrentSearch()).result.current.summary).toBe('');
  });

  it('finds the saved search of its Filter, whatever else the saved link says', () => {
    (useSavedSearches as jest.Mock).mockReturnValue({ data: [savedOf('other-id'), saved] });

    const { result } = renderHook(() => useCurrentSearch());

    expect(result.current.savedSearch).toBe(saved);
  });

  it('has no link while the map saves its Filters, nor at its starting view', () => {
    (useMapLinkSearch as jest.Mock).mockReturnValue(undefined);
    expect(renderHook(() => useCurrentSearch()).result.current.mapLink).toBeUndefined();

    (useMapLinkSearch as jest.Mock).mockReturnValue('');
    expect(renderHook(() => useCurrentSearch()).result.current.mapLink).toBeUndefined();
  });
});
