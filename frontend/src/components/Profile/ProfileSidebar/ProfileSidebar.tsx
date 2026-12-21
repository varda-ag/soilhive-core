import { useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';

import BookmarkIcon from 'assets/icons/bookmark-outline-icon.svg?react';
import ServerIcon from 'assets/icons/server-icon.svg?react';
import { SideMenu, type SideMenuSection } from 'components/SideMenu/SideMenu';
import useDevice from 'hooks/useDevice';
import { useAuthContext } from '../../../auth/AuthContextProvider';
import { PROFILE_PATHS } from '../../../configuration/routes';

import styles from './ProfileSidebar.module.scss';

// The menu of the user's own pages (SP-6151). Collapsed to its icons on a phone, where the page
// needs the width, and opened there over the page.
export function ProfileSidebar() {
  const { t } = useTranslation('profile');
  const { logout } = useAuthContext();
  const { isMobileLayout } = useDevice();
  const navigate = useNavigate();

  const handleLogout = useCallback(() => {
    logout();
    navigate('/');
  }, [logout, navigate]);

  const sections = useMemo(
    (): SideMenuSection[] => [
      {
        key: 'data',
        title: t('menu.sections.data'),
        items: [
          { url: PROFILE_PATHS.SAVED_SEARCHES, title: t('menu.saved_searches'), Icon: BookmarkIcon },
          { url: PROFILE_PATHS.DATA_REQUESTS, title: t('menu.data_requests'), Icon: ServerIcon },
        ],
      },
    ],
    [t],
  );

  return (
    <div className={styles.ProfileSidebar}>
      <SideMenu
        testId="sh-profile-sidebar"
        sections={sections}
        logoutText={t('menu.logout')}
        onLogout={handleLogout}
        isCollapsedByDefault={isMobileLayout}
      />
    </div>
  );
}
