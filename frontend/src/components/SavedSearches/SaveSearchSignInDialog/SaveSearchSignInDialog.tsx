import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';

import BookmarkImage from 'assets/images/saved-search-bookmark.svg?react';
import { Dialog } from 'components/Dialog/Dialog';
import { useMapLinkPath } from 'hooks/useMapLink';
import { useAuthContext } from '../../../auth/AuthContextProvider';
import { MAP_LINK_SIGNIN_STATE_KEY } from '../../../domain/mapLink';

import styles from './SaveSearchSignInDialog.module.scss';

interface Props {
  onClose: () => void;
}

// "Log in to save searches" (SP-6150): the bookmark for a guest. As SignInDialog, the sign-in or
// sign-up brings them back to the map's selection and filters, to save it from there.
export function SaveSearchSignInDialog({ onClose }: Props) {
  const { t } = useTranslation('availability');
  const { login, signup } = useAuthContext();
  const { pathname } = useLocation();
  const mapLinkPath = useMapLinkPath();
  // Home's own URL is its Map link; elsewhere the sign-in carries it (docs/adr/0089)
  const pageState = pathname !== '/' ? { [MAP_LINK_SIGNIN_STATE_KEY]: mapLinkPath } : undefined;

  const onLogin = () => {
    onClose();
    login(pageState);
  };
  const onRegister = () => {
    onClose();
    signup(pageState);
  };

  return (
    <Dialog
      visible
      header={t('saved_searches.sign_in.title')}
      className={styles.SaveSearchSignInDialog}
      contentClassName={styles.Content}
      secondaryText={t('saved_searches.sign_in.register')}
      primaryText={t('saved_searches.sign_in.login')}
      closeOnOverlay
      onPrimary={onLogin}
      onSecondary={onRegister}
      onClose={onClose}
    >
      <BookmarkImage aria-hidden="true" />
      <p className={styles.Lead}>{t('saved_searches.sign_in.lead')}</p>
      <p className={styles.Text}>{t('saved_searches.sign_in.text')}</p>
    </Dialog>
  );
}
