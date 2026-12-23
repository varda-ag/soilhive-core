import { useCallback, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useClickAway } from 'react-use';

import BookmarkIcon from 'assets/icons/bookmark-outline-icon.svg?react';
import ServerIcon from 'assets/icons/server-icon.svg?react';
import UserIcon from 'assets/icons/user-icon.svg?react';
import { SideMenu, type SideMenuSection } from 'components/SideMenu/SideMenu';
import useDevice from 'hooks/useDevice';
import { useAuthContext } from '../../../auth/AuthContextProvider';
import { PROFILE_PATHS } from '../../../configuration/routes';

import styles from './ProfileSidebar.module.scss';

// The menu of the user's own pages (SP-6151). On a phone, where the page needs the width, it shows
// only its icons, and opened it lies over the page: it closes again when a page is picked or the
// page beside it is tapped. On a wider screen it keeps its own state.
export function ProfileSidebar() {
  const { t } = useTranslation('profile');
  const { logout } = useAuthContext();
  const { isMobileLayout } = useDevice();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const menuRef = useRef<HTMLDivElement>(null);
  // Open only on the page it was opened on, so going to another page by any means closes it
  const [openedOn, setOpenedOn] = useState<string | null>(null);
  const closeOnPhone = useCallback(() => setOpenedOn(null), []);

  useClickAway(menuRef, closeOnPhone);

  const handleLogout = useCallback(() => {
    logout();
    navigate('/');
  }, [logout, navigate]);

  const sections = useMemo(
    (): SideMenuSection[] => [
      {
        key: 'personal-settings',
        title: t('menu.sections.personal_settings'),
        items: [{ url: PROFILE_PATHS.MY_PROFILE, title: t('menu.my_profile'), Icon: UserIcon }],
      },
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
    <div ref={menuRef} className={styles.ProfileSidebar}>
      <SideMenu
        testId="sh-profile-sidebar"
        sections={sections}
        logoutText={t('menu.logout')}
        onLogout={handleLogout}
        {...(isMobileLayout && {
          isCollapsed: openedOn !== pathname,
          onCollapsedChange: (isCollapsed: boolean) => setOpenedOn(isCollapsed ? null : pathname),
          onNavigate: closeOnPhone,
        })}
      />
    </div>
  );
}
