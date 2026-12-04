import { Trans, useTranslation } from 'react-i18next';

import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Dialog } from 'components/Dialog/Dialog';
import type { MyAccessRequestRow } from 'hooks/useMyAccessRequestRows';

import styles from './DeleteAccessRequestDialog.module.scss';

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
    <Dialog
      visible
      header={t('private_datasets.delete_dialog.title')}
      className={styles.DeleteAccessRequestDialog}
      contentClassName={styles.Content}
      secondaryText={t('private_datasets.delete_dialog.cancel')}
      primaryText={t('private_datasets.delete_dialog.confirm')}
      isLoading={isDeleting}
      closeOnOverlay
      onSecondary={onCancel}
      onPrimary={onConfirm}
      onClose={onCancel}
    >
      <TrashIcon className={styles.Icon} />
      <p className={styles.Text}>
        <Trans
          t={t}
          i18nKey="private_datasets.delete_dialog.text"
          components={{ strong: <strong /> }}
          values={{ datasetName: row.datasetName }}
        />
      </p>
      {row.otherPendingDatasetNames.length > 0 && (
        <p className={styles.Text} data-testid="sh-delete-access-request-others">
          <Trans
            t={t}
            i18nKey="private_datasets.delete_dialog.also_deleted"
            components={{ strong: <strong /> }}
            values={{ datasetNames: row.otherPendingDatasetNames.join(', ') }}
          />
        </p>
      )}
    </Dialog>
  );
}
