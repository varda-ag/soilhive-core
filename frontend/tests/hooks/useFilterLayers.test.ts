import { renderHook } from '@testing-library/react';
import { useApiQuery } from 'hooks/useApiQuery';
import { useFilterLayers } from 'hooks/useFilterLayers';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));

const useApiQueryMock = useApiQuery as jest.Mock;

// The options the hook passed to useApiQuery on its last render.
const queryOptions = () => useApiQueryMock.mock.calls[useApiQueryMock.mock.calls.length - 1][0];

const LAYER = {
  id: 'ds-a:ph:h2o',
  dataset_id: 'ds-a',
  dataset_name: 'Dataset A',
  data_type: 'point',
  soil_property: 'ph',
  procedure: 'h2o',
  min_depth: 0,
  max_depth: 30,
  min_sampling_date: null,
  max_sampling_date: null,
  depth_ranges: [{ min_depth: 0, max_depth: 30 }],
  years: [2020],
};

describe('useFilterLayers', () => {
  beforeEach(() => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false, isError: false });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('reads the layers of a filter, with no retry and no global error toast', () => {
    renderHook(() => useFilterLayers('f1'));

    expect(queryOptions()).toMatchObject({
      endpoint: '/data-filters/f1/layers',
      method: 'GET',
      queryKey: ['data-filter-layers', 'f1'],
      enabled: true,
      retry: false,
      showErrorNotification: false,
    });
  });

  it('does not fetch without a filter id', () => {
    renderHook(() => useFilterLayers(undefined));

    expect(queryOptions().enabled).toBe(false);
  });

  it('encodes the filter id, so it cannot name another endpoint', () => {
    renderHook(() => useFilterLayers('../datasets?x='));

    expect(queryOptions().endpoint).toBe('/data-filters/..%2Fdatasets%3Fx%3D/layers');
  });

  it.each(['.', '..'])('refuses the filter id %s without a request, as an error', filterId => {
    const { result } = renderHook(() => useFilterLayers(filterId));

    expect(queryOptions().enabled).toBe(false);
    expect(result.current).toEqual({ data: undefined, isLoading: false, isError: true });
  });

  it('returns the layers as a PluginQueryResult', () => {
    useApiQueryMock.mockReturnValue({ data: [LAYER], isLoading: false, isError: true, refetch: jest.fn() });

    const { result } = renderHook(() => useFilterLayers('f1'));

    expect(result.current).toEqual({ data: [LAYER], isLoading: false, isError: true });
  });
});
