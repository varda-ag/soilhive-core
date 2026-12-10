import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import { Dialog } from 'components/Dialog/Dialog';
import { PROFILE_PATHS } from 'configuration/routes';
import AlarmBellIcon from 'assets/icons/color-alarm-bell-icon.svg?react';

import styles from './RequestDataSentDialog.module.scss';

interface Props {
  onClose: () => void;
}

// After a request for more data reached the admins. The design has no screen for it: this is the
// access request's own "sent" popup, with its own words. "Go to profile page" opens the tab that
// lists the user's requests for more data (SP-6118).
export function RequestDataSentDialog({ onClose }: Props) {
  const { t } = useTranslation('availability');
  const navigate = useNavigate();

  const goToProfile = () => {
    navigate(PROFILE_PATHS.DATA_REQUESTS_ADDITIONAL_DATA);
    onClose();
  };

  return (
    <Dialog
      visible
      header={t('more_data_user_request.sent.title')}
      className={styles.RequestDataSentDialog}
      contentClassName={styles.Content}
      secondaryText={t('more_data_user_request.close')}
      primaryText={t('more_data_user_request.go_to_profile')}
      closeOnOverlay
      onSecondary={onClose}
      onPrimary={goToProfile}
      onClose={onClose}
    >
      <AlarmBellIcon />
      <p className={styles.Text}>{t('more_data_user_request.sent.text')}</p>
    </Dialog>
  );
}
