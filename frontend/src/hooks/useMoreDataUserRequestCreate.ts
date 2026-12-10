import { useCallback, useMemo } from 'react';
import type { AccessRequestCreated, MoreDataUserRequestCreateBody } from 'types/backend';
import type { UserRequestError } from 'utilities/userRequestError';
import { useApiMutation } from './useApiMutation';

// What the backend takes (backend/src/user-requests.yaml); the reason's limit is the form's own
export const MORE_DATA_REQUESTED_DATA_MAX_LENGTH = 1000;
export const MORE_DATA_REASON_MAX_LENGTH = 180;
export const MORE_DATA_LOCATION_MAX_LENGTH = 200;

export interface MoreDataUserRequestInput {
  locationName: string;
  // The map's Filters, so admins can open the request as a Map link. Left out when the map has none.
  filterId?: string;
  coverageFilterId?: string;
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
    async ({
      locationName,
      filterId,
      coverageFilterId,
      requestedData,
      reason,
    }: MoreDataUserRequestInput): Promise<AccessRequestCreated> => {
      const why = reason.trim();
      try {
        return await createUserRequest({
          kind: 'more_data',
          location_name: locationName.trim(),
          requested_data: requestedData.trim(),
          ...(filterId !== undefined && { filter_id: filterId }),
          // The backend takes it only beside the full one
          ...(filterId !== undefined && coverageFilterId !== undefined && { coverage_filter_id: coverageFilterId }),
          ...(why !== '' && { message: why }),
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
