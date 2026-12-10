import { useMemo } from 'react';
import type { MoreDataUserRequestOwn, UserRequestOwn } from 'types/backend';
import { useMyUserRequests } from './useMyUserRequests';

// A withdrawn request is one the user deleted, so the profile page never shows it
export type MyMoreDataRequestStatus = Exclude<UserRequestOwn['status'], 'withdrawn'>;

// One of the user's own requests for more data, as their profile page lists them (SP-6118)
export interface MyMoreDataRequestRow {
  id: string;
  locationName: string;
  requestedData: string;
  createdAt: string;
  status: MyMoreDataRequestStatus;
  // The admin's message to the user when closing it
  reason: string | null;
}

type ListedRequest = MoreDataUserRequestOwn & { status: MyMoreDataRequestStatus };

const isListed = (request: UserRequestOwn): request is ListedRequest => request.kind === 'more_data' && request.status !== 'withdrawn';

const rowOf = (request: ListedRequest): MyMoreDataRequestRow => ({
  id: request.id,
  locationName: request.location_name,
  // Sent before SP-6097, a request holds what it asks for and why in its message
  requestedData: request.requested_data ?? request.message ?? '',
  createdAt: request.created_at,
  status: request.status,
  reason: request.reason,
});

// The signed-in user's own requests for more data, newest first, without the ones they deleted
export function useMyMoreDataRequestRows() {
  const { requests, isLoading, isError } = useMyUserRequests();
  const rows = useMemo(() => requests?.filter(isListed).map(rowOf) ?? [], [requests]);
  return { rows, isLoading, isError };
}
