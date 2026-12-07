import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { Dialog } from 'components/Dialog/Dialog';
import { useMapLinkPath } from 'hooks/useMapLink';
import { useAuthContext } from '../../auth/AuthContextProvider';
import type { SigninPageState } from '../../auth/signinPageState';
import { MAP_LINK_SIGNIN_STATE_KEY } from '../../domain/mapLink';

import styles from './SignInDialog.module.scss';

interface Props {
  visible: boolean;
  // What the page itself puts back after the sign-in
  pageState?: SigninPageState;
  // What the visitor logs in for; downloading when left out
  message?: string;
  onClose: () => void;
}

/**
 * Asks a signed-out visitor to log in before an action that needs a sign-in, as the legacy platform did
 * before a download (docs/adr/0075). Like it, the sign-in brings them back to the page they were on, the
 * map's selection and filters with them, and they take the action again. The action is downloading
 * unless a `message` names another. Home's URL is a Map link, so only a sign-in started off Home carries
 * one, for Home's state and Back (docs/adr/0089).
 */
export function SignInDialog({ visible, pageState, message, onClose }: Props) {
  const { t } = useTranslation('common');
  const shownMessage = message ?? t('auth.sign_in_to_download');
  const { login } = useAuthContext();
  const { pathname } = useLocation();
  const mapLinkPath = useMapLinkPath();

  const onLogin = () => {
    onClose();
    login({ ...(pathname !== '/' && { [MAP_LINK_SIGNIN_STATE_KEY]: mapLinkPath }), ...pageState });
  };

  return (
    <Dialog
      visible={visible}
      ariaLabel={shownMessage}
      secondaryText={t('auth.cancel')}
      primaryText={t('auth.login')}
      className={styles.SignInDialog}
      contentClassName={styles.Content}
      closeOnOverlay={true}
      onPrimary={onLogin}
      onSecondary={onClose}
      onClose={onClose}
    >
      <div className={styles.Hero} />
      <p className={styles.Message}>{shownMessage}</p>
    </Dialog>
  );
}
