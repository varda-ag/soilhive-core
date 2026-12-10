import { Trans, useTranslation } from 'react-i18next';

import { DeleteUserRequestDialog } from 'components/Profile/DeleteUserRequestDialog/DeleteUserRequestDialog';
import type { MyMoreDataRequestRow } from 'hooks/useMyMoreDataRequestRows';

interface Props {
  row: MyMoreDataRequestRow;
  isDeleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// Asks before deleting one of the user's own requests for more data, named by its place
export function DeleteMoreDataRequestDialog({ row, isDeleting, onConfirm, onCancel }: Props) {
  const { t } = useTranslation('profile');

  return (
    <DeleteUserRequestDialog
      title={t('additional_data.delete_dialog.title')}
      isDeleting={isDeleting}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>
        <Trans
          t={t}
          i18nKey="additional_data.delete_dialog.text"
          components={{ strong: <strong /> }}
          values={{ locationName: row.locationName }}
        />
      </p>
    </DeleteUserRequestDialog>
  );
}
