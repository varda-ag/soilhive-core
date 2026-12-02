import { useMemo } from 'react';
import type { AccessRequestAdminView, AccessRequestItemStatus } from 'types/backend';
import { useApiQuery } from './useApiQuery';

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
// first in each group. `status=all` stops at the latest 200 requests, so the pending ones are read
// on their own as well, and none of them is left out however old it is.
export function useAdminAccessRequests() {
  const pending = useApiQuery<AccessRequestAdminView[]>({
    endpoint: '/user-requests',
    method: 'GET',
    parameters: [
      ['kind', 'access'],
      ['status', 'pending'],
    ],
    queryKey: [...ADMIN_ACCESS_REQUESTS_QUERY_KEY, 'pending'],
    enabled: true,
    // Another admin may have decided meanwhile
    disableCache: true,
  });
  const all = useApiQuery<AccessRequestAdminView[]>({
    endpoint: '/user-requests',
    method: 'GET',
    parameters: [
      ['kind', 'access'],
      ['status', 'all'],
    ],
    queryKey: [...ADMIN_ACCESS_REQUESTS_QUERY_KEY, 'all'],
    enabled: true,
    disableCache: true,
  });

  const rows = useMemo(() => {
    // A request in both lists shows once
    const requests = new Map<string, AccessRequestAdminView>();
    for (const request of [...(all.data ?? []), ...(pending.data ?? [])]) {
      requests.set(request.id, request);
    }
    return [...requests.values()].flatMap(rowsOf).sort(pendingFirstThenNewest);
  }, [all.data, pending.data]);

  // A list never read: the rows would look complete without it. A list that only failed to be read
  // again keeps its rows, so an open row and the message typed in it stay.
  const isError = (pending.isError && pending.data === undefined) || (all.isError && all.data === undefined);

  return { rows, isLoading: pending.isLoading || all.isLoading, isError };
}
