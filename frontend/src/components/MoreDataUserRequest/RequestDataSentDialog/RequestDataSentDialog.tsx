import { useTranslation } from 'react-i18next';

import { Dialog } from 'components/Dialog/Dialog';
import AlarmBellIcon from 'assets/icons/color-alarm-bell-icon.svg?react';

import styles from './RequestDataSentDialog.module.scss';

interface Props {
  onClose: () => void;
}

// After a request for more data reached the admins. The design has no screen for it: this is the
// access request's own "sent" popup, with its own words.
export function RequestDataSentDialog({ onClose }: Props) {
  const { t } = useTranslation('availability');

  return (
    <Dialog
      visible
      header={t('more_data_user_request.sent.title')}
      className={styles.RequestDataSentDialog}
      contentClassName={styles.Content}
      primaryText={t('more_data_user_request.close')}
      closeOnOverlay
      onPrimary={onClose}
      onClose={onClose}
    >
      <AlarmBellIcon />
      <p className={styles.Text}>{t('more_data_user_request.sent.text')}</p>
    </Dialog>
  );
}
