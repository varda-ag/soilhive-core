import { useMemo } from 'react';
import type { AccessRequestItemStatus, AccessRequestOwn, UserRequestOwn } from 'types/backend';
import { useMyUserRequests } from './useMyUserRequests';

// A withdrawn item is one the user deleted, so the profile page never shows it
export type MyAccessRequestStatus = Exclude<AccessRequestItemStatus, 'withdrawn'>;

// One Dataset of one of the user's own Access Requests, as their profile page lists them (SP-5989)
export interface MyAccessRequestRow {
  // The request's id and the Dataset's slug, unique in the list
  id: string;
  requestId: string;
  datasetSlug: string;
  datasetName: string;
  // What the user said they will use the data for
  message: string | null;
  createdAt: string;
  status: MyAccessRequestStatus;
  // The admin's message to the user, on an approval as on a denial
  reason: string | null;
  // The request's other pending Datasets: deleting a request withdraws all of them at once
  otherPendingDatasetNames: string[];
}

const isAccessRequest = (request: UserRequestOwn): request is AccessRequestOwn => request.kind === 'access';

const rowsOf = (request: AccessRequestOwn): MyAccessRequestRow[] =>
  request.items.flatMap(item =>
    item.status === 'withdrawn'
      ? []
      : [
          {
            id: `${request.id}/${item.dataset.slug}`,
            requestId: request.id,
            datasetSlug: item.dataset.slug,
            datasetName: item.dataset.name,
            message: request.message,
            createdAt: request.created_at,
            status: item.status,
            reason: item.reason,
            otherPendingDatasetNames: request.items
              .filter(other => other.status === 'pending' && other.dataset.slug !== item.dataset.slug)
              .map(other => other.dataset.name),
          },
        ],
  );

// The signed-in user's own Access Requests, one row per Dataset, newest first. Their other kinds of
// User Request are left out (ADR 0087).
export function useMyAccessRequestRows() {
  const { requests, isLoading, isError } = useMyUserRequests();
  const rows = useMemo(() => requests?.filter(isAccessRequest).flatMap(rowsOf) ?? [], [requests]);
  return { rows, isLoading, isError };
}
