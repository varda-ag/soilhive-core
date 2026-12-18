import { renderHook } from '@testing-library/react';
import { useApiQuery } from 'hooks/useApiQuery';
import { useFilterDescription } from 'hooks/useFilterDescription';
import { useRaster } from 'hooks/useRaster';
import { useSoilProperties } from 'hooks/useSoilProperties';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));
jest.mock('hooks/useRaster', () => ({ useRaster: jest.fn() }));
jest.mock('hooks/useSoilProperties', () => ({ useSoilProperties: jest.fn() }));

const CRITERIA = { soil_properties: ['ph'], raster_filters: { land_cover: [10] }, licenses: ['cc-by-4-0'] };

const mockNames = ({ isLoading = false, isLicensesError = false } = {}) => {
  (useSoilProperties as jest.Mock).mockReturnValue({ data: isLoading ? undefined : [{ id: 'ph', property_name: 'pH' }], isLoading });
  (useRaster as jest.Mock).mockReturnValue({
    allCategories: isLoading ? undefined : [{ id: 'land_cover', name: 'Land Cover', mappings: { '10': 'Trees' } }],
    isLoading,
  });
  (useApiQuery as jest.Mock).mockReturnValue({
    data: isLoading || isLicensesError ? undefined : [{ id: 'cc-by-4-0', name: 'CC BY 4.0' }],
    isLoading,
  });
};

describe('useFilterDescription', () => {
  it('describes the criteria by name', () => {
    mockNames();

    expect(renderHook(() => useFilterDescription(CRITERIA)).result.current).toBe('pH, Trees, CC BY 4.0');
  });

  it('is undefined while the criteria or the names load', () => {
    mockNames();
    expect(renderHook(() => useFilterDescription(undefined)).result.current).toBeUndefined();

    mockNames({ isLoading: true });
    expect(renderHook(() => useFilterDescription(CRITERIA)).result.current).toBeUndefined();
  });

  it('names a license by its id when the licenses failed to load', () => {
    mockNames({ isLicensesError: true });

    expect(renderHook(() => useFilterDescription(CRITERIA)).result.current).toBe('pH, Trees, cc-by-4-0');
  });
});
