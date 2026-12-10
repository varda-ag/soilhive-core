import { Trans, useTranslation } from 'react-i18next';

import { DeleteUserRequestDialog } from 'components/Profile/DeleteUserRequestDialog/DeleteUserRequestDialog';
import type { MyAccessRequestRow } from 'hooks/useMyAccessRequestRows';

interface Props {
  row: MyAccessRequestRow;
  isDeleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// Asks before deleting one of the user's own Access Requests. A request sent for several Datasets
// is deleted whole, so the others it still waits on are named too.
export function DeleteAccessRequestDialog({ row, isDeleting, onConfirm, onCancel }: Props) {
  const { t } = useTranslation('profile');

  return (
    <DeleteUserRequestDialog
      title={t('private_datasets.delete_dialog.title')}
      isDeleting={isDeleting}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>
        <Trans
          t={t}
          i18nKey="private_datasets.delete_dialog.text"
          components={{ strong: <strong /> }}
          values={{ datasetName: row.datasetName }}
        />
      </p>
      {row.otherPendingDatasetNames.length > 0 && (
        <p data-testid="sh-delete-access-request-others">
          <Trans
            t={t}
            i18nKey="private_datasets.delete_dialog.also_deleted"
            components={{ strong: <strong /> }}
            values={{ datasetNames: row.otherPendingDatasetNames.join(', ') }}
          />
        </p>
      )}
    </DeleteUserRequestDialog>
  );
}
