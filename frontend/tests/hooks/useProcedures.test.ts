import { renderHook } from '@testing-library/react';
import { useApiQuery } from 'hooks/useApiQuery';
import { useProcedures } from 'hooks/useProcedures';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));

const useApiQueryMock = useApiQuery as jest.Mock;

const PROCEDURE = { id: 'lab-procedure-water', technique: 'lab procedure', laboratory_method: 'water [H2O]' };

describe('useProcedures', () => {
  beforeEach(() => {
    useApiQueryMock.mockReturnValue({ data: undefined, isLoading: false, isError: false });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('reads every procedure, with no global error toast', () => {
    renderHook(() => useProcedures());

    expect(useApiQueryMock).toHaveBeenCalledWith({
      endpoint: '/procedures',
      method: 'GET',
      queryKey: ['procedures'],
      enabled: true,
      showErrorNotification: false,
    });
  });

  it('returns the procedures as a PluginQueryResult', () => {
    useApiQueryMock.mockReturnValue({ data: [PROCEDURE], isLoading: false, isError: true, refetch: jest.fn() });

    const { result } = renderHook(() => useProcedures());

    expect(result.current).toEqual({ data: [PROCEDURE], isLoading: false, isError: true });
  });
});
