import { renderHook } from '@testing-library/react';
import { useApiQuery } from 'hooks/useApiQuery';
import { useDebounce } from 'hooks/useDebounce';
import { useDataFilterQuery } from 'hooks/useDataFilterQuery';
import type { DataFilterDTO } from 'types/backend';

jest.mock('hooks/useApiQuery', () => ({
  useApiQuery: jest.fn(),
}));

jest.mock('hooks/useDebounce', () => ({
  useDebounce: jest.fn((value: unknown, _delay: number) => ({ value, isPending: false })),
}));

const useApiQueryMock = useApiQuery as jest.MockedFunction<typeof useApiQuery>;
const useDebounceMock = useDebounce as jest.MockedFunction<typeof useDebounce>;

const MOCK_GEOMETRY = {
  type: 'Polygon' as const,
  coordinates: [
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ],
  ],
};

const MOCK_FILTERS: DataFilterDTO = {
  geometries: [MOCK_GEOMETRY],
  parameters: { min_depth: 0, max_depth: 50 },
};

const MOCK_STORED_FILTER = {
  id: 'stored-filter-id',
  filter: MOCK_FILTERS,
};

describe('useDataFilterQuery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useDebounceMock.mockImplementation((value: unknown) => ({ value, isPending: false }));
  });

  it('returns loading state when request is in progress', () => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: true } as any);

    const { result } = renderHook(() => useDataFilterQuery(MOCK_FILTERS));

    expect(result.current.isLoading).toBe(true);
    expect(result.current.filterId).toBeUndefined();
    expect(result.current.selectedFilters).toBeUndefined();
  });

  it('returns filterId and selectedFilters when loaded', () => {
    useApiQueryMock.mockReturnValue({ data: MOCK_STORED_FILTER, isLoading: false } as any);

    const { result } = renderHook(() => useDataFilterQuery(MOCK_FILTERS));

    expect(result.current.isLoading).toBe(false);
    expect(result.current.filterId).toBe('stored-filter-id');
    expect(result.current.selectedFilters).toEqual(MOCK_STORED_FILTER);
  });

  it('returns loading state while the debounce is pending, though data is still the previous filter', () => {
    useDebounceMock.mockImplementation(() => ({ value: { filters: MOCK_FILTERS, enabled: true }, isPending: true }));
    useApiQueryMock.mockReturnValue({ data: MOCK_STORED_FILTER, isLoading: false } as any);

    const { result } = renderHook(() => useDataFilterQuery(MOCK_FILTERS));

    expect(result.current.isLoading).toBe(true);
  });

  it('returns isError when the request fails', () => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false, isError: true } as any);

    const { result } = renderHook(() => useDataFilterQuery(MOCK_FILTERS));

    expect(result.current.isError).toBe(true);
    expect(result.current.filterId).toBeUndefined();
  });

  it('calls the correct endpoint with POST method and debounced filters as body', () => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false } as any);

    renderHook(() => useDataFilterQuery(MOCK_FILTERS));

    expect(useApiQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/data-filters',
        method: 'POST',
        body: MOCK_FILTERS,
        queryKey: ['data-filter', MOCK_FILTERS],
      }),
    );
  });

  it('is enabled when geometries are provided and enabled is true', () => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false } as any);

    renderHook(() => useDataFilterQuery(MOCK_FILTERS, true));

    expect(useApiQueryMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
  });

  it('is disabled when geometries array is empty', () => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false } as any);
    const filtersWithoutGeometries: DataFilterDTO = { geometries: [], parameters: {} };

    renderHook(() => useDataFilterQuery(filtersWithoutGeometries, true));

    expect(useApiQueryMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });

  it('is disabled when enabled param is false', () => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false } as any);

    renderHook(() => useDataFilterQuery(MOCK_FILTERS, false));

    expect(useApiQueryMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });

  describe("with a Map link's Filter (docs/adr/0089)", () => {
    // Its stored form, keys in the jsonb column's order
    const LINKED = { id: 'linked-id', filter: { parameters: { max_depth: 50, min_depth: 0 }, geometries: [MOCK_GEOMETRY] } };

    it('uses it as it is, without a POST, while the filters are its content', () => {
      useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false } as any);

      const { result } = renderHook(() => useDataFilterQuery(MOCK_FILTERS, true, 500, [LINKED]));

      expect(useApiQueryMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
      expect(result.current).toEqual({ filterId: 'linked-id', selectedFilters: LINKED, isLoading: false, isError: false });
    });

    it('uses it while the filters differ from it only in the order of a list', () => {
      useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false } as any);
      const stored = { id: 'linked-id', filter: { geometries: [MOCK_GEOMETRY], parameters: { soil_properties: ['usda-texture', 'ph'] } } };
      const filters: DataFilterDTO = { geometries: [MOCK_GEOMETRY], parameters: { soil_properties: ['ph', 'usda-texture'] } };

      const { result } = renderHook(() => useDataFilterQuery(filters, true, 500, [stored]));

      expect(useApiQueryMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
      expect(result.current.filterId).toBe('linked-id');
    });

    it('POSTs once the visitor has changed something', () => {
      useApiQueryMock.mockReturnValue({ data: MOCK_STORED_FILTER, isLoading: false } as any);
      const changed: DataFilterDTO = { ...MOCK_FILTERS, parameters: { min_depth: 0, max_depth: 30 } };

      const { result } = renderHook(() => useDataFilterQuery(changed, true, 500, [LINKED]));

      expect(useApiQueryMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, body: changed }));
      expect(result.current.filterId).toBe('stored-filter-id');
    });

    it('uses the latest of several linked Filters with the content, as a link opened in place adds one', () => {
      useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false } as any);
      const other = { id: 'other-id', filter: { geometries: [MOCK_GEOMETRY], parameters: { soil_properties: ['ph'] } } };
      const sameAsLinked = { ...LINKED, id: 'newer-id' };

      expect(renderHook(() => useDataFilterQuery(MOCK_FILTERS, true, 500, [LINKED, other])).result.current.filterId).toBe('linked-id');
      expect(renderHook(() => useDataFilterQuery(MOCK_FILTERS, true, 500, [LINKED, sameAsLinked])).result.current.filterId).toBe(
        'newer-id',
      );
    });

    it('is loading while the debounce is pending', () => {
      useDebounceMock.mockImplementation(() => ({ value: { filters: MOCK_FILTERS, enabled: true }, isPending: true }));
      useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false } as any);

      const { result } = renderHook(() => useDataFilterQuery({ ...MOCK_FILTERS, parameters: {} }, true, 500, [LINKED]));

      expect(result.current).toMatchObject({ filterId: 'linked-id', isLoading: true });
    });
  });

  it('passes filters and enabled through useDebounce with 300ms delay', () => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false } as any);

    renderHook(() => useDataFilterQuery(MOCK_FILTERS));

    expect(useDebounceMock).toHaveBeenCalledWith({ filters: MOCK_FILTERS, enabled: true }, 500);
  });
});
