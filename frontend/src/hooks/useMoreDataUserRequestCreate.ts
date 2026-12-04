import { useCallback, useMemo } from 'react';
import type { AccessRequestCreated, MoreDataUserRequestCreateBody } from 'types/backend';
import type { UserRequestError } from 'utilities/userRequestError';
import { useApiMutation } from './useApiMutation';

// What the backend takes (backend/src/user-requests.yaml); the reason's limit is the form's own
export const MORE_DATA_MESSAGE_MAX_LENGTH = 1000;
export const MORE_DATA_REASON_MAX_LENGTH = 180;
export const MORE_DATA_LOCATION_MAX_LENGTH = 200;

// The message names what is wanted and, when given, why, so admins can tell them apart
const REQUESTED_DATA_LABEL = 'Requested data: ';
const REASON_LABEL = 'Why: ';
const SEPARATOR = '\n\n';
export const MORE_DATA_REQUESTED_DATA_MAX_LENGTH =
  MORE_DATA_MESSAGE_MAX_LENGTH - REQUESTED_DATA_LABEL.length - SEPARATOR.length - REASON_LABEL.length - MORE_DATA_REASON_MAX_LENGTH;

export const moreDataMessageOf = (requestedData: string, reason: string): string => {
  const wanted = `${REQUESTED_DATA_LABEL}${requestedData.trim()}`;
  const why = reason.trim();
  return why === '' ? wanted : `${wanted}${SEPARATOR}${REASON_LABEL}${why}`;
};

export interface MoreDataUserRequestInput {
  locationName: string;
  // The map's data filter: its area and the filters picked on it. Left out when the map has none.
  filterId?: string;
  requestedData: string;
  reason: string;
}

// A request for more data from the signed-in user (backend ADR 0087). No toast: the form says what
// went wrong, as it stays open.
export function useMoreDataUserRequestCreate() {
  const {
    mutateAsync: createUserRequest,
    isPending,
    isError,
  } = useApiMutation<AccessRequestCreated, MoreDataUserRequestCreateBody>({
    endpoint: '/user-requests',
    method: 'POST',
    showErrorNotification: false,
  });

  const mutateAsync = useCallback(
    async ({ locationName, filterId, requestedData, reason }: MoreDataUserRequestInput): Promise<AccessRequestCreated> => {
      try {
        return await createUserRequest({
          kind: 'more_data',
          location_name: locationName.trim(),
          ...(filterId !== undefined && { filter_id: filterId }),
          message: moreDataMessageOf(requestedData, reason),
        });
      } catch (error) {
        const { status, raw } = (error ?? {}) as { status?: number; raw?: unknown };
        throw { status: status ?? 0, body: raw } satisfies UserRequestError;
      }
    },
    [createUserRequest],
  );

  return useMemo(() => ({ mutateAsync, isPending, isError }), [mutateAsync, isPending, isError]);
}
