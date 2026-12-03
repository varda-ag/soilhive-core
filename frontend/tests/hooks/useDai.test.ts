import { renderHook } from '@testing-library/react';
import { useApiQuery } from 'hooks/useApiQuery';
import { useDai } from 'hooks/useDai';

jest.mock('hooks/useApiQuery', () => ({
  useApiQuery: jest.fn(),
}));

jest.mock('hooks/useDebounce', () => ({
  useDebounce: jest.fn((value: unknown) => ({ value, isPending: false })),
}));

const useApiQueryMock = useApiQuery as jest.MockedFunction<typeof useApiQuery>;

const BBOX: [number, number, number, number] = [0, 0, 1, 1];
const WHOLE_MAP_DAI = { resolution: 5, min: 0, max: 1, cells: { a: 1, b: 0.5 } };
const SELECTION_DAI = { resolution: 5, min: 0, max: 1, cells: { a: 1 } };

describe('useDai', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns the DAI that loaded', () => {
    useApiQueryMock.mockReturnValue({ data: WHOLE_MAP_DAI, isLoading: false, isError: false } as any);

    const { result } = renderHook(() => useDai('filter-1', BBOX, 5));

    expect(result.current.dai).toBe(WHOLE_MAP_DAI);
  });

  it('keeps the last DAI while the query waits for a new filter, then switches once to the new one', () => {
    useApiQueryMock.mockReturnValue({ data: WHOLE_MAP_DAI, isLoading: false, isError: false } as any);
    const { result, rerender } = renderHook(({ filterId, enabled }) => useDai(filterId, BBOX, 5, enabled), {
      initialProps: { filterId: 'filter-1' as string | undefined, enabled: true },
    });

    // The new filter is being made: the query is off and has no data for its key
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false, isError: false } as any);
    rerender({ filterId: undefined, enabled: false });
    expect(result.current.dai).toBe(WHOLE_MAP_DAI);

    // The DAI for the new filter is loading
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: true, isError: false } as any);
    rerender({ filterId: 'filter-2', enabled: true });
    expect(result.current.dai).toBe(WHOLE_MAP_DAI);
    expect(result.current.isLoading).toBe(true);

    useApiQueryMock.mockReturnValue({ data: SELECTION_DAI, isLoading: false, isError: false } as any);
    rerender({ filterId: 'filter-2', enabled: true });
    expect(result.current.dai).toBe(SELECTION_DAI);
    expect(result.current.isLoading).toBe(false);
  });

  it('drops the last DAI when the new one fails, as it is for another area or filter', () => {
    useApiQueryMock.mockReturnValue({ data: WHOLE_MAP_DAI, isLoading: false, isError: false } as any);
    const { result, rerender } = renderHook(({ filterId }) => useDai(filterId, BBOX, 5), {
      initialProps: { filterId: 'filter-1' },
    });

    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false, isError: true } as any);
    rerender({ filterId: 'filter-2' });

    expect(result.current.dai).toBeUndefined();
    expect(result.current.isError).toBe(true);
  });
});
