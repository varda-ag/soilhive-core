import { Trans, useTranslation } from 'react-i18next';

import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Dialog } from 'components/Dialog/Dialog';

import styles from './RemovePluginDialog.module.scss';

interface Props {
  url: string;
  isRemoving: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// Asks before removing a Plugin Connection: there is no undo
export function RemovePluginDialog({ url, isRemoving, onConfirm, onCancel }: Props) {
  const { t } = useTranslation('admin');

  return (
    <Dialog
      visible
      header={t('plugins.remove_dialog.title')}
      className={styles.RemovePluginDialog}
      contentClassName={styles.Content}
      secondaryText={t('plugins.remove_dialog.cancel')}
      primaryText={t('plugins.remove_dialog.confirm')}
      isLoading={isRemoving}
      closeOnOverlay
      onPrimary={onConfirm}
      onSecondary={onCancel}
      onClose={onCancel}
    >
      <TrashIcon className={styles.Icon} />
      <p>
        <Trans t={t} i18nKey="plugins.remove_dialog.message" values={{ url }} components={{ strong: <strong /> }} />
      </p>
      <p>{t('plugins.remove_dialog.detail')}</p>
    </Dialog>
  );
}
