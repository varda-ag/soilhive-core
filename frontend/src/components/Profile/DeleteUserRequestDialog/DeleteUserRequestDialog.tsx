import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Dialog } from 'components/Dialog/Dialog';

import styles from './DeleteUserRequestDialog.module.scss';

interface Props {
  title: string;
  isDeleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  // The question, one <p> per paragraph
  children: ReactNode;
}

// Asks before deleting one of the user's own requests, of any kind, or one of their Saved Searches
export function DeleteUserRequestDialog({ title, isDeleting, onConfirm, onCancel, children }: Props) {
  const { t } = useTranslation('profile');

  return (
    <Dialog
      visible
      header={title}
      className={styles.DeleteUserRequestDialog}
      contentClassName={styles.Content}
      secondaryText={t('data_requests.delete_dialog.cancel')}
      primaryText={t('data_requests.delete_dialog.confirm')}
      isLoading={isDeleting}
      closeOnOverlay
      onSecondary={onCancel}
      onPrimary={onConfirm}
      onClose={onCancel}
    >
      <TrashIcon className={styles.Icon} />
      {children}
    </Dialog>
  );
}
