import { Trans, useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import { Dialog } from 'components/Dialog/Dialog';
import { PROFILE_PATHS } from 'configuration/routes';
import AlarmBellIcon from 'assets/icons/color-alarm-bell-icon.svg?react';
import LockCircleIcon from 'assets/icons/color-lock-circle-icon.svg?react';

import styles from './AccessRequestStatusDialog.module.scss';

interface Props {
  // 'sent': the request just went to the admins. 'alreadyRequested': the user's own pending request
  // names the Dataset already, so the backend would refuse another (a 409).
  status: 'sent' | 'alreadyRequested';
  datasetName: string;
  onClose: () => void;
}

// The dashboards plugin's popups after a request (SP-5988). "Go to profile page" opens the page that
// lists the user's own requests and their status (SP-5989).
export function AccessRequestStatusDialog({ status, datasetName, onClose }: Props) {
  const { t } = useTranslation('availability');
  const navigate = useNavigate();
  const isSent = status === 'sent';

  const goToProfile = () => {
    navigate(PROFILE_PATHS.DATA_REQUESTS);
    onClose();
  };

  return (
    <Dialog
      visible
      header={t(isSent ? 'access_request.sent.title' : 'access_request.already_requested.title')}
      className={styles.AccessRequestStatusDialog}
      contentClassName={styles.Content}
      secondaryText={t('access_request.close')}
      primaryText={t('access_request.go_to_profile')}
      closeOnOverlay
      onSecondary={onClose}
      onPrimary={goToProfile}
      onClose={onClose}
    >
      {isSent ? <AlarmBellIcon /> : <LockCircleIcon />}
      <p className={styles.Text}>
        {isSent ? (
          t('access_request.sent.text')
        ) : (
          <Trans t={t} i18nKey="access_request.already_requested.text" components={{ strong: <strong /> }} values={{ datasetName }} />
        )}
      </p>
    </Dialog>
  );
}
