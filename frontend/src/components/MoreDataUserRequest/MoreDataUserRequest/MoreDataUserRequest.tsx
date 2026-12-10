import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { SoilhiveMapSelectionType } from 'components/Map/SoilhiveMapSelectionChangeEvent';
import { SignInDialog } from 'components/SignInDialog/SignInDialog';
import useAvailability from 'hooks/useAvailability';
import useAvailabilityMap from 'hooks/useAvailabilityMap';
import {
  MORE_DATA_LOCATION_MAX_LENGTH,
  MORE_DATA_REQUESTED_DATA_MAX_LENGTH,
  useMoreDataUserRequestCreate,
} from 'hooks/useMoreDataUserRequestCreate';
import { usePickedFilterNames } from 'hooks/usePickedFilterNames';
import { detailOf } from 'utilities/userRequestError';
import { useAuthContext } from '../../../auth/AuthContextProvider';
import { RequestDataDialog, type RequestDataFormValues } from '../RequestDataDialog/RequestDataDialog';
import { RequestDataSentDialog } from '../RequestDataSentDialog/RequestDataSentDialog';

interface Props {
  onClose: () => void;
}

// The place a selection starts as when the map has no name for it, as the backend needs one. A
// searched place has the search's name.
const DEFAULT_LOCATION_KEYS: Record<SoilhiveMapSelectionType, string> = {
  'drawn-polygon': 'more_data_user_request.form.default_location.drawn_polygon',
  'h3-cell': 'more_data_user_request.form.default_location.h3_cell',
  country: 'more_data_user_request.form.default_location.other',
  continent: 'more_data_user_request.form.default_location.other',
};
// With nothing selected the area is the map view, which the map reports as a drawn polygon
const defaultLocationKey = (isSelected: boolean, selectionType: SoilhiveMapSelectionType): string =>
  isSelected ? DEFAULT_LOCATION_KEYS[selectionType] : 'more_data_user_request.form.default_location.map_view';

// From a "request data" link on the map (SP-6015) to a sent request for more data about the area
// selected on it. A signed-out visitor is asked to log in first: only a signed-in user can make one
// (backend ADR 0081), and the sign-in brings them back to the same selection and filters.
export function MoreDataUserRequest({ onClose }: Props) {
  const { t } = useTranslation('availability');
  const { isAuthenticated } = useAuthContext();

  if (!isAuthenticated) {
    return <SignInDialog visible message={t('more_data_user_request.sign_in')} onClose={onClose} />;
  }
  return <SignedInMoreDataUserRequest onClose={onClose} />;
}

function SignedInMoreDataUserRequest({ onClose }: Props) {
  const { t } = useTranslation('availability');
  const { locationName, selectionType, selection } = useAvailabilityMap();
  const { filterId, isLoadingFilterId, coverageFilterId, isLoadingPartialFilter } = useAvailability();
  const pickedFilterNames = usePickedFilterNames();
  const { mutateAsync: createRequest, isPending: isSubmitting } = useMoreDataUserRequestCreate();
  const [isSent, setIsSent] = useState(false);
  const [sendError, setSendError] = useState<string>();

  // Both stay editable. Taken once, on opening: the filters can't change behind the dialog.
  // Cut to what the form takes, so a long place name doesn't open it with an error.
  const [initialValues] = useState(() => ({
    location: (locationName || t(defaultLocationKey(selection.features.length > 0, selectionType))).slice(0, MORE_DATA_LOCATION_MAX_LENGTH),
    requestedData: pickedFilterNames.join(', ').slice(0, MORE_DATA_REQUESTED_DATA_MAX_LENGTH),
  }));

  // A refusal keeps the form open with what was typed, and the form says why
  const sendRequest = useCallback(
    async ({ location, requestedData, reason }: RequestDataFormValues) => {
      setSendError(undefined);
      try {
        await createRequest({ locationName: location, filterId, coverageFilterId, requestedData, reason });
        setIsSent(true);
      } catch (error) {
        const detail = detailOf(error);
        setSendError(
          detail ? t('more_data_user_request.error.with_reason', { reason: detail }) : t('more_data_user_request.error.without_reason'),
        );
      }
    },
    [createRequest, filterId, coverageFilterId, t],
  );

  if (isSent) {
    return <RequestDataSentDialog onClose={onClose} />;
  }
  return (
    <RequestDataDialog
      initialValues={initialValues}
      // A filter that failed to save leaves no id: the request is sent without one
      isWaiting={isLoadingFilterId || isLoadingPartialFilter}
      isSubmitting={isSubmitting}
      sendError={sendError}
      onClose={onClose}
      onSubmit={sendRequest}
    />
  );
}
