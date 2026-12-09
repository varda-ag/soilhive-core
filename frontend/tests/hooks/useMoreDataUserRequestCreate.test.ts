import { renderHook } from '@testing-library/react';
import { useMoreDataUserRequestCreate } from 'hooks/useMoreDataUserRequestCreate';
import { useRequest } from '../../src/api-client';

jest.mock('../../src/api-client', () => ({ useRequest: jest.fn() }));
jest.mock('../../src/configuration/api', () => ({ BACKEND_BASE_URL: 'https://api.example.com' }));

// Runs mutationFn directly, so the test reads the request it makes.
jest.mock('@tanstack/react-query', () => ({
  useMutation: jest.fn(({ mutationFn }: { mutationFn: unknown }) => ({ mutateAsync: mutationFn, isPending: false, isError: false })),
}));

const request = jest.fn();
(useRequest as jest.Mock).mockReturnValue({ request });

const created = { id: 'request-1', kind: 'more_data', status: 'pending', created_at: '2026-12-04T10:00:00.000Z' };

const input = {
  locationName: ' Nakuru, Kenya ',
  filterId: 'filter-1',
  coverageFilterId: 'coverage-filter-1',
  requestedData: ' pH, Organic carbon ',
  reason: ' A soil carbon study ',
};

describe('useMoreDataUserRequestCreate', () => {
  beforeEach(() => {
    request.mockResolvedValue(created);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('asks for more data about the place and the map filters, with what is wanted apart from why', async () => {
    const { result } = renderHook(() => useMoreDataUserRequestCreate());

    await expect(result.current.mutateAsync(input)).resolves.toEqual(created);

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://api.example.com/user-requests',
        method: 'POST',
        showErrorNotification: false,
        body: {
          kind: 'more_data',
          location_name: 'Nakuru, Kenya',
          requested_data: 'pH, Organic carbon',
          filter_id: 'filter-1',
          coverage_filter_id: 'coverage-filter-1',
          message: 'A soil carbon study',
        },
      }),
    );
  });

  it('leaves out the filters when the map has none, and the coverage one without the full one', async () => {
    const { result } = renderHook(() => useMoreDataUserRequestCreate());

    await result.current.mutateAsync({ ...input, filterId: undefined, coverageFilterId: undefined });
    await result.current.mutateAsync({ ...input, filterId: undefined });

    for (const [{ body }] of request.mock.calls) {
      expect(body).not.toHaveProperty('filter_id');
      expect(body).not.toHaveProperty('coverage_filter_id');
    }
  });

  it('leaves out the message when no reason is given', async () => {
    const { result } = renderHook(() => useMoreDataUserRequestCreate());

    await result.current.mutateAsync({ ...input, reason: '   ' });

    expect(request.mock.calls[0][0].body).not.toHaveProperty('message');
  });

  it('passes on a refusal with its status and problem body', async () => {
    const body = { detail: 'You already have 10 pending requests for more data: wait for an answer, or withdraw one' };
    request.mockRejectedValue({ status: 429, raw: body });
    const { result } = renderHook(() => useMoreDataUserRequestCreate());

    await expect(result.current.mutateAsync(input)).rejects.toEqual({ status: 429, body });
  });

  it('passes on a failure without a response as status 0', async () => {
    request.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useMoreDataUserRequestCreate());

    await expect(result.current.mutateAsync(input)).rejects.toEqual({ status: 0, body: undefined });
  });
});
