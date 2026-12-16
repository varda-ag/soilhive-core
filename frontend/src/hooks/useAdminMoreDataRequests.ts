import { useMemo } from 'react';
import { buildRequestMapLinkSearch } from '../domain/mapLink';
import type { MoreDataUserRequestAdminView } from 'types/backend';
import { useApiQuery } from './useApiQuery';
import { useRefreshPendingRequestsCount } from './useAdminPendingRequestsCount';

export const ADMIN_MORE_DATA_REQUESTS_QUERY_KEY = ['user-requests', 'admin', 'more_data'];

export type MoreDataRequestStatus = MoreDataUserRequestAdminView['status'];

// One request for more data, which an admin closes when they have dealt with it (backend ADR 0087)
export interface MoreDataRequestRow {
  id: string;
  // The requester's email when the request has no name
  requesterName: string;
  email: string;
  locationName: string;
  // Home's search for the requester's map, or null when it had no Filter
  mapLinkSearch: string | null;
  requestedData: string;
  // Why, in the requester's words, if they said
  message: string | null;
  createdAt: string;
  status: MoreDataRequestStatus;
  // The admin's message to the requester when closing
  reason: string | null;
  adminNotes: string | null;
}

const STATUS_ORDER: Record<MoreDataRequestStatus, number> = { pending: 0, finished: 1, withdrawn: 2 };

export const compareMoreDataStatus = (a: MoreDataRequestStatus, b: MoreDataRequestStatus) => STATUS_ORDER[a] - STATUS_ORDER[b];

const pendingFirstThenNewest = (a: MoreDataRequestRow, b: MoreDataRequestRow) =>
  Number(b.status === 'pending') - Number(a.status === 'pending') || b.createdAt.localeCompare(a.createdAt);

const rowOf = (request: MoreDataUserRequestAdminView): MoreDataRequestRow => ({
  id: request.id,
  requesterName: request.requester_name?.trim() || request.requested_by,
  email: request.requested_by,
  locationName: request.location_name,
  mapLinkSearch: request.filter_id
    ? buildRequestMapLinkSearch({
        filterId: request.filter_id,
        // Sent without one (before SP-6097): the full Filter stands in, which opens only if it has
        // no Data type or Data access
        coverageFilterId: request.coverage_filter_id ?? request.filter_id,
        locationName: request.location_name,
      })
    : null,
  // Sent before SP-6097, a request holds what it asks for and why in its message
  requestedData: request.requested_data ?? request.message ?? '',
  message: request.requested_data === null ? null : request.message,
  createdAt: request.created_at,
  status: request.status,
  reason: request.reason,
  adminNotes: request.admin_notes ?? null,
});

// The requests for more data for the admins: the pending ones first, newest first in each group.
// `status=all` has every pending request, however old, and the latest 200.
export function useAdminMoreDataRequests() {
  const { data, dataUpdatedAt, isLoading, isError } = useApiQuery<MoreDataUserRequestAdminView[]>({
    endpoint: '/user-requests',
    method: 'GET',
    parameters: [
      ['kind', 'more_data'],
      ['status', 'all'],
    ],
    queryKey: ADMIN_MORE_DATA_REQUESTS_QUERY_KEY,
    enabled: true,
    // Another admin may have closed one meanwhile
    disableCache: true,
  });

  useRefreshPendingRequestsCount(dataUpdatedAt);

  const rows = useMemo(() => (data ?? []).map(rowOf).sort(pendingFirstThenNewest), [data]);

  // A list that only failed to be read again keeps its rows, so an open row and the message typed
  // in it stay.
  return { rows, isLoading, isError: isError && data === undefined };
}
