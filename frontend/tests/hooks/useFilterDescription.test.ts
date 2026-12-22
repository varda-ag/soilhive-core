import { renderHook } from '@testing-library/react';
import { useApiQuery } from 'hooks/useApiQuery';
import { useFilterDescription } from 'hooks/useFilterDescription';
import { useRaster } from 'hooks/useRaster';
import { useSoilProperties } from 'hooks/useSoilProperties';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));
jest.mock('hooks/useRaster', () => ({ useRaster: jest.fn() }));
jest.mock('hooks/useSoilProperties', () => ({ useSoilProperties: jest.fn() }));

const CRITERIA = { soil_properties: ['ph'], raster_filters: { land_cover: [10] }, licenses: ['cc-by-4-0'] };

const mockNames = ({ isPending = false, isRasterError = false, isLicensesError = false } = {}) => {
  (useSoilProperties as jest.Mock).mockReturnValue({ data: isPending ? undefined : [{ id: 'ph', property_name: 'pH' }], isPending });
  (useRaster as jest.Mock).mockReturnValue({
    allCategories: isPending || isRasterError ? undefined : [{ id: 'land_cover', name: 'Land Cover', mappings: { '10': 'Trees' } }],
    isError: isRasterError,
  });
  (useApiQuery as jest.Mock).mockReturnValue({
    data: isPending || isLicensesError ? undefined : [{ id: 'cc-by-4-0', name: 'CC BY 4.0' }],
    isPending,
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

    mockNames({ isPending: true });
    expect(renderHook(() => useFilterDescription(CRITERIA)).result.current).toBeUndefined();
  });

  it('names a license by its id when the licenses failed to load', () => {
    mockNames({ isLicensesError: true });

    expect(renderHook(() => useFilterDescription(CRITERIA)).result.current).toBe('pH, Trees, cc-by-4-0');
  });

  it('leaves the raster filters out when they failed to load', () => {
    mockNames({ isRasterError: true });

    expect(renderHook(() => useFilterDescription(CRITERIA)).result.current).toBe('pH, CC BY 4.0');
  });
});
