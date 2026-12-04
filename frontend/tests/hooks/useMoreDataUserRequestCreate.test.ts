import { renderHook } from '@testing-library/react';
import {
  MORE_DATA_MESSAGE_MAX_LENGTH,
  MORE_DATA_REASON_MAX_LENGTH,
  MORE_DATA_REQUESTED_DATA_MAX_LENGTH,
  moreDataMessageOf,
  useMoreDataUserRequestCreate,
} from 'hooks/useMoreDataUserRequestCreate';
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

  it('asks for more data about the place and the map filter, with what is wanted and why in the message', async () => {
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
          filter_id: 'filter-1',
          message: 'Requested data: pH, Organic carbon\n\nWhy: A soil carbon study',
        },
      }),
    );
  });

  it('leaves out the filter when the map has none', async () => {
    const { result } = renderHook(() => useMoreDataUserRequestCreate());

    await result.current.mutateAsync({ ...input, filterId: undefined });

    expect(request.mock.calls[0][0].body).not.toHaveProperty('filter_id');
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

describe('moreDataMessageOf', () => {
  it('says why only when a reason is given', () => {
    expect(moreDataMessageOf('pH', '')).toBe('Requested data: pH');
    expect(moreDataMessageOf('pH', '   ')).toBe('Requested data: pH');
  });

  it('fits in what the backend takes, at the longest the form allows', () => {
    const message = moreDataMessageOf('d'.repeat(MORE_DATA_REQUESTED_DATA_MAX_LENGTH), 'r'.repeat(MORE_DATA_REASON_MAX_LENGTH));

    expect(message).toHaveLength(MORE_DATA_MESSAGE_MAX_LENGTH);
  });
});
