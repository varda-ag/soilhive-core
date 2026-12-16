import { renderHook } from '@testing-library/react';
import { useAdminAccessRequests } from 'hooks/useAdminAccessRequests';
import { useApiQuery } from 'hooks/useApiQuery';
import { useRefreshPendingRequestsCount } from 'hooks/useAdminPendingRequestsCount';
import type { AccessRequestAdminView } from 'types/backend';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));
jest.mock('hooks/useAdminPendingRequestsCount', () => ({ useRefreshPendingRequestsCount: jest.fn() }));

type Item = AccessRequestAdminView['items'][number];

const item = (slug: string, overrides: Partial<Item> = {}): Item => ({
  dataset: { slug, name: `Name of ${slug}`, visibility: 'private', published: true, archived: false },
  status: 'pending',
  granted: null,
  reason: null,
  decided_at: null,
  decided_by: null,
  ...overrides,
});

const request = (
  id: string,
  createdAt: string,
  items: Item[],
  overrides: Partial<AccessRequestAdminView> = {},
): AccessRequestAdminView => ({
  id,
  kind: 'access',
  requested_by: `${id}@example.com`,
  capabilities: ['preview', 'download'],
  message: 'A soil project',
  requester_name: `Requester ${id}`,
  country: 'IT',
  organisation: 'Soil Lab',
  organisation_website: 'https://soillab.example.com/',
  admin_notes: null,
  admin_notes_updated_by: null,
  admin_notes_updated_at: null,
  status: 'pending',
  created_at: createdAt,
  items,
  ...overrides,
});

const mockList = (data: AccessRequestAdminView[] | undefined, state = {}) => {
  (useApiQuery as jest.Mock).mockReturnValue({ data, isLoading: false, isError: false, ...state });
};

describe('useAdminAccessRequests', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('reads the Access Requests once, fresh each time', () => {
    mockList([]);

    renderHook(() => useAdminAccessRequests());

    expect(useApiQuery).toHaveBeenCalledTimes(1);
    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/user-requests',
        method: 'GET',
        parameters: [
          ['kind', 'access'],
          ['status', 'all'],
        ],
        queryKey: ['access-requests', 'admin'],
        disableCache: true,
      }),
    );
  });

  it("shows one row per Dataset, with what the request says about the requester and the admins' notes on it", () => {
    mockList([
      request('r1', '2026-11-20T10:00:00.000Z', [item('ds-a'), item('ds-b', { status: 'denied', reason: 'Not yet' })], {
        admin_notes: 'Source of data found at the owner’s site',
      }),
    ]);

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows).toEqual([
      {
        id: 'r1/ds-a',
        requestId: 'r1',
        requesterName: 'Requester r1',
        email: 'r1@example.com',
        country: 'IT',
        organisation: 'Soil Lab',
        organisationWebsite: 'https://soillab.example.com/',
        message: 'A soil project',
        createdAt: '2026-11-20T10:00:00.000Z',
        datasetSlug: 'ds-a',
        datasetName: 'Name of ds-a',
        status: 'pending',
        reason: null,
        adminNotes: 'Source of data found at the owner’s site',
        isApprovable: true,
        isDatasetArchived: false,
      },
      expect.objectContaining({
        id: 'r1/ds-b',
        datasetSlug: 'ds-b',
        status: 'denied',
        reason: 'Not yet',
        adminNotes: 'Source of data found at the owner’s site',
      }),
    ]);
  });

  it('lists the pending rows first, newest first in each group', () => {
    mockList([
      request('approved-new', '2026-11-30T10:00:00.000Z', [item('ds-a', { status: 'approved' })], { status: 'finished' }),
      request('pending-new', '2026-11-20T10:00:00.000Z', [item('ds-b')]),
      request('pending-old', '2026-11-01T10:00:00.000Z', [item('ds-a')]),
      request('withdrawn-old', '2026-10-01T10:00:00.000Z', [item('ds-b', { status: 'withdrawn' })], { status: 'withdrawn' }),
    ]);

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows.map(row => row.requestId)).toEqual(['pending-new', 'pending-old', 'approved-new', 'withdrawn-old']);
  });

  it("uses the requester's email when the request has no name", () => {
    mockList([request('r1', '2026-11-20T10:00:00.000Z', [item('ds-a')], { requester_name: null })]);

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows[0].requesterName).toBe('r1@example.com');
  });

  it.each([
    ['public', { visibility: 'public' as const }],
    ['not published', { published: false }],
    ['archived', { archived: true }],
  ])('marks a row whose Dataset is %s as one that can only be declined', (_, dataset) => {
    const pendingItem = item('ds-a');
    mockList([request('r1', '2026-11-20T10:00:00.000Z', [{ ...pendingItem, dataset: { ...pendingItem.dataset, ...dataset } }])]);

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows[0].isApprovable).toBe(false);
  });

  it('is loading while the list is, with no rows yet', () => {
    mockList(undefined, { isLoading: true });

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.isLoading).toBe(true);
    expect(result.current.rows).toEqual([]);
  });

  it('marks a row whose Dataset was deleted, which has no settings page left', () => {
    const archived = item('ds-a');
    mockList([
      request('r1', '2026-11-20T10:00:00.000Z', [{ ...archived, dataset: { ...archived.dataset, archived: true } }, item('ds-b')]),
    ]);

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows).toEqual([
      expect.objectContaining({ datasetSlug: 'ds-a', isDatasetArchived: true }),
      expect.objectContaining({ datasetSlug: 'ds-b', isDatasetArchived: false }),
    ]);
  });

  describe('when the list fails', () => {
    const latest = [request('r1', '2026-11-20T10:00:00.000Z', [item('ds-a')])];

    it("says the requests couldn't be read when the list never was", () => {
      mockList(undefined, { isError: true });

      const { result } = renderHook(() => useAdminAccessRequests());

      expect(result.current.isError).toBe(true);
    });

    it('keeps the rows it has when reading the list again fails', () => {
      mockList(latest, { isError: true });

      const { result } = renderHook(() => useAdminAccessRequests());

      expect(result.current.isError).toBe(false);
      expect(result.current.rows.map(row => row.id)).toEqual(['r1/ds-a']);
    });
  });

  it("has the sidebar's count of pending requests read again each time the list is read", () => {
    (useApiQuery as jest.Mock).mockReturnValue({ data: [], dataUpdatedAt: 1234, isLoading: false, isError: false });

    renderHook(() => useAdminAccessRequests());

    expect(useRefreshPendingRequestsCount).toHaveBeenCalledWith(1234);
  });
});
