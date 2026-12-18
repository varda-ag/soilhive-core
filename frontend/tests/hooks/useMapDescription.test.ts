import { renderHook } from '@testing-library/react';
import useAvailability from 'hooks/useAvailability';
import useAvailabilityMap from 'hooks/useAvailabilityMap';
import { useFilterDescription } from 'hooks/useFilterDescription';
import { useMapDescription } from 'hooks/useMapDescription';

jest.mock('hooks/useAvailability', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useAvailabilityMap', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useFilterDescription', () => ({ useFilterDescription: jest.fn() }));

const DATASET_FILTERS = { soil_properties: ['ph'] };

const mockMap = (map: { isSelected: boolean; selectionType: string; locationName?: string }) =>
  (useAvailabilityMap as jest.Mock).mockReturnValue({
    selection: { type: 'FeatureCollection', features: map.isSelected ? [{ type: 'Feature' }] : [] },
    selectionType: map.selectionType,
    locationName: map.locationName,
  });

describe('useMapDescription', () => {
  beforeEach(() => {
    (useAvailability as jest.Mock).mockReturnValue({ datasetFilters: DATASET_FILTERS });
    (useFilterDescription as jest.Mock).mockReturnValue('pH');
  });

  it("describes Home's filters", () => {
    mockMap({ isSelected: true, selectionType: 'drawn-polygon' });

    expect(renderHook(() => useMapDescription()).result.current).toEqual({ areaName: 'My polygon', filterDescription: 'pH' });
    expect(useFilterDescription).toHaveBeenCalledWith(DATASET_FILTERS);
  });

  it('names the view "Map view" when nothing is selected, though the map reports a drawn polygon', () => {
    mockMap({ isSelected: false, selectionType: 'drawn-polygon' });

    expect(renderHook(() => useMapDescription()).result.current.areaName).toBe('Map view');
  });

  it('names a searched place, also one the map only moved to', () => {
    mockMap({ isSelected: false, selectionType: 'country', locationName: 'Turin, Italy' });

    expect(renderHook(() => useMapDescription()).result.current.areaName).toBe('Turin, Italy');
  });
});
