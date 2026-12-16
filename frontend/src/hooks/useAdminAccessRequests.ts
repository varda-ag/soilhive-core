import { useMemo } from 'react';
import type { AccessRequestAdminView, AccessRequestItemStatus } from 'types/backend';
import { useApiQuery } from './useApiQuery';
import { useRefreshPendingRequestsCount } from './useAdminPendingRequestsCount';

export const ADMIN_ACCESS_REQUESTS_QUERY_KEY = ['access-requests', 'admin'];

// One Dataset of one Access Request: the admin decides each one on its own (ADR 0082)
export interface AccessRequestRow {
  // The request's id and the Dataset's slug, unique in the list
  id: string;
  requestId: string;
  // The requester's email when the request has no name
  requesterName: string;
  email: string;
  country: string | null;
  organisation: string | null;
  organisationWebsite: string | null;
  // What the requester means to use the data for
  message: string | null;
  createdAt: string;
  datasetSlug: string;
  datasetName: string;
  status: AccessRequestItemStatus;
  // The admin's message to the requester
  reason: string | null;
  // The admins' own notes on the whole request, the same on each of its rows
  adminNotes: string | null;
  // An approval needs the Dataset still published, private and not archived; a denial always goes through
  isApprovable: boolean;
  // A deleted Dataset has no settings page left to manage its access list on
  isDatasetArchived: boolean;
}

const STATUS_ORDER: Record<AccessRequestItemStatus, number> = { pending: 0, approved: 1, denied: 2, withdrawn: 3 };

export const compareStatus = (a: AccessRequestItemStatus, b: AccessRequestItemStatus) => STATUS_ORDER[a] - STATUS_ORDER[b];

const pendingFirstThenNewest = (a: AccessRequestRow, b: AccessRequestRow) =>
  Number(b.status === 'pending') - Number(a.status === 'pending') || b.createdAt.localeCompare(a.createdAt);

const rowsOf = (request: AccessRequestAdminView): AccessRequestRow[] =>
  request.items.map(item => ({
    id: `${request.id}/${item.dataset.slug}`,
    requestId: request.id,
    requesterName: request.requester_name?.trim() || request.requested_by,
    email: request.requested_by,
    country: request.country,
    organisation: request.organisation,
    organisationWebsite: request.organisation_website,
    message: request.message,
    createdAt: request.created_at,
    datasetSlug: item.dataset.slug,
    datasetName: item.dataset.name,
    status: item.status,
    reason: item.reason,
    adminNotes: request.admin_notes ?? null,
    isApprovable: item.dataset.published && item.dataset.visibility === 'private' && !item.dataset.archived,
    isDatasetArchived: item.dataset.archived,
  }));

// The Access Requests for the admins' queue, one row per Dataset: the pending ones first, newest
// first in each group. `status=all` has every pending request, however old, and the latest 200.
export function useAdminAccessRequests() {
  const { data, dataUpdatedAt, isLoading, isError } = useApiQuery<AccessRequestAdminView[]>({
    endpoint: '/user-requests',
    method: 'GET',
    parameters: [
      ['kind', 'access'],
      ['status', 'all'],
    ],
    queryKey: ADMIN_ACCESS_REQUESTS_QUERY_KEY,
    enabled: true,
    // Another admin may have decided meanwhile
    disableCache: true,
  });

  useRefreshPendingRequestsCount(dataUpdatedAt);

  const rows = useMemo(() => (data ?? []).flatMap(rowsOf).sort(pendingFirstThenNewest), [data]);

  // A list that only failed to be read again keeps its rows, so an open row and the message typed
  // in it stay.
  return { rows, isLoading, isError: isError && data === undefined };
}
