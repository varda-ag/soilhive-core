import { renderHook } from '@testing-library/react';
import { useAdminAccessRequests } from 'hooks/useAdminAccessRequests';
import { useApiQuery } from 'hooks/useApiQuery';
import type { AccessRequestAdminView } from 'types/backend';

jest.mock('hooks/useApiQuery', () => ({ useApiQuery: jest.fn() }));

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

// The hook reads `status=pending` first, then `status=all`
const mockLists = (pending: AccessRequestAdminView[] | undefined, all: AccessRequestAdminView[] | undefined, state = {}) => {
  (useApiQuery as jest.Mock).mockImplementation(({ parameters }: { parameters: [string, string][] }) => {
    const data = parameters.some(([name, value]) => name === 'status' && value === 'pending') ? pending : all;
    return { data, isLoading: false, isError: false, ...state };
  });
};

describe('useAdminAccessRequests', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('reads the pending Access Requests and the latest of every state, fresh each time', () => {
    mockLists([], []);

    renderHook(() => useAdminAccessRequests());

    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/user-requests',
        method: 'GET',
        parameters: [
          ['kind', 'access'],
          ['status', 'pending'],
        ],
        queryKey: ['access-requests', 'admin', 'pending'],
        disableCache: true,
      }),
    );
    expect(useApiQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/user-requests',
        method: 'GET',
        parameters: [
          ['kind', 'access'],
          ['status', 'all'],
        ],
        queryKey: ['access-requests', 'admin', 'all'],
        disableCache: true,
      }),
    );
  });

  it("shows one row per Dataset, with what the request says about the requester and the admins' notes on it", () => {
    mockLists(
      [
        request('r1', '2026-11-20T10:00:00.000Z', [item('ds-a'), item('ds-b', { status: 'denied', reason: 'Not yet' })], {
          admin_notes: 'Source of data found at the owner’s site',
        }),
      ],
      [],
    );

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

  it('shows a request in both lists once, and an old pending one missing from the latest', () => {
    const shared = request('shared', '2026-11-25T10:00:00.000Z', [item('ds-a')]);
    const oldPending = request('old', '2026-01-01T10:00:00.000Z', [item('ds-a')]);
    mockLists([oldPending, shared], [shared]);

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows.map(row => row.id)).toEqual(['shared/ds-a', 'old/ds-a']);
  });

  it('lists the pending rows first, newest first in each group', () => {
    mockLists(
      [request('pending-old', '2026-11-01T10:00:00.000Z', [item('ds-a')])],
      [
        request('approved-new', '2026-11-30T10:00:00.000Z', [item('ds-a', { status: 'approved' })], { status: 'finished' }),
        request('pending-new', '2026-11-20T10:00:00.000Z', [item('ds-b')]),
        request('withdrawn-old', '2026-10-01T10:00:00.000Z', [item('ds-b', { status: 'withdrawn' })], { status: 'withdrawn' }),
      ],
    );

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows.map(row => row.requestId)).toEqual(['pending-new', 'pending-old', 'approved-new', 'withdrawn-old']);
  });

  it("uses the requester's email when the request has no name", () => {
    mockLists([request('r1', '2026-11-20T10:00:00.000Z', [item('ds-a')], { requester_name: null })], []);

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows[0].requesterName).toBe('r1@example.com');
  });

  it.each([
    ['public', { visibility: 'public' as const }],
    ['not published', { published: false }],
    ['archived', { archived: true }],
  ])('marks a row whose Dataset is %s as one that can only be declined', (_, dataset) => {
    const pendingItem = item('ds-a');
    mockLists([request('r1', '2026-11-20T10:00:00.000Z', [{ ...pendingItem, dataset: { ...pendingItem.dataset, ...dataset } }])], []);

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows[0].isApprovable).toBe(false);
  });

  it('is loading while either list is, with no rows yet', () => {
    mockLists(undefined, undefined, { isLoading: true });

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.isLoading).toBe(true);
    expect(result.current.rows).toEqual([]);
  });

  it('marks a row whose Dataset was deleted, which has no settings page left', () => {
    const archived = item('ds-a');
    mockLists(
      [request('r1', '2026-11-20T10:00:00.000Z', [{ ...archived, dataset: { ...archived.dataset, archived: true } }, item('ds-b')])],
      [],
    );

    const { result } = renderHook(() => useAdminAccessRequests());

    expect(result.current.rows).toEqual([
      expect.objectContaining({ datasetSlug: 'ds-a', isDatasetArchived: true }),
      expect.objectContaining({ datasetSlug: 'ds-b', isDatasetArchived: false }),
    ]);
  });

  describe('when a list fails', () => {
    // Each list's own state, as useApiQuery returns it
    const mockListStates = (pending: object, all: object) => {
      (useApiQuery as jest.Mock).mockImplementation(({ parameters }: { parameters: [string, string][] }) => ({
        data: undefined,
        isLoading: false,
        isError: false,
        ...(parameters.some(([name, value]) => name === 'status' && value === 'pending') ? pending : all),
      }));
    };
    const latest = [request('r1', '2026-11-20T10:00:00.000Z', [item('ds-a')])];

    it.each([
      ['the pending list', { isError: true }, { data: latest }],
      ['the latest list', { data: latest }, { isError: true }],
    ])("says the requests couldn't be read when %s never was", (_, pending, all) => {
      mockListStates(pending, all);

      const { result } = renderHook(() => useAdminAccessRequests());

      expect(result.current.isError).toBe(true);
    });

    it('keeps the rows it has when reading a list again fails', () => {
      mockListStates({ data: latest, isError: true }, { data: latest });

      const { result } = renderHook(() => useAdminAccessRequests());

      expect(result.current.isError).toBe(false);
      expect(result.current.rows.map(row => row.id)).toEqual(['r1/ds-a']);
    });
  });
});
