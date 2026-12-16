import { useCallback, useMemo, useState, type FunctionComponent, type SVGProps } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import classnames from 'classnames';
import SeparateIcon from 'assets/icons/small-separate-icon.svg?react';
import LogoutIcon from 'assets/icons/logout-icon.svg?react';
import AwardIcon from 'assets/icons/award-icon.svg?react';
import LockIcon from 'assets/icons/lock-icon.svg?react';
import MegaphoneHollowIcon from 'assets/icons/megaphone-hollow-icon.svg?react';
import MapPinIcon from 'assets/icons/map-pin-icon.svg?react';
import ImageIcon from 'assets/icons/image-icon.svg?react';
import PlugIcon from 'assets/icons/plug-icon.svg?react';
import ServerIcon from 'assets/icons/server-icon.svg?react';
import FilterIcon from 'assets/icons/filter2-icon.svg?react';
import DownloadIcon from 'assets/icons/download-icon.svg?react';
import UserIcon from 'assets/icons/user-icon.svg?react';
import { ADMIN_PATHS } from '../../../configuration/admin';
import { useAuthContext } from '../../../auth/AuthContextProvider';
import {
  ADMIN_PORTAL_DATA_MENU,
  ADMIN_PORTAL_LEGAL_MENU,
  ADMIN_PORTAL_UI_MENU,
  ADMIN_PORTAL_USERS_MENU,
  MAP_BASED_FILTERS,
  useEntitlements,
  type Action,
} from 'hooks/useEntitlementsHook';

import styles from './AdminSidebar.module.scss';
import { hasTextContent } from '../../../utilities/validation';
import useTheme from 'hooks/useTheme';
import { useAdminPendingRequestsCount } from 'hooks/useAdminPendingRequestsCount';

// Higher counts show as "99+", so the badge keeps its size
const MAX_BADGE_COUNT = 99;

type AdminMenuNavConfig = {
  title: string;
  // Entitlement required to see the section's items.
  action: Action;
  items: {
    url: string;
    // Overrides the section's action for this item, e.g. a page visible to more roles than the rest of its section.
    action?: Action;
    title: string;
    Icon: FunctionComponent<SVGProps<SVGSVGElement>>;
    disabled: boolean;
    showMarker?: boolean;
    // A count shown after the title, e.g. of pending requests; hidden when 0
    badge?: number;
  }[];
};

export function AdminSidebar() {
  const { t } = useTranslation('admin');
  const { can } = useEntitlements();
  const pendingRequestsCount = useAdminPendingRequestsCount(can(ADMIN_PORTAL_USERS_MENU));
  const { themeConfig } = useTheme();
  const { logout } = useAuthContext();
  const navigate = useNavigate();
  const [isCollapsed, setIsCollapsed] = useState(false);

  const handleLogout = useCallback(() => {
    logout();
    navigate('/');
  }, [logout, navigate]);

  const DATA_SECTION = useMemo((): AdminMenuNavConfig => {
    return {
      title: 'data',
      action: ADMIN_PORTAL_DATA_MENU,
      items: [
        {
          url: ADMIN_PATHS.DATASETS,
          title: 'datasets',
          Icon: ServerIcon,
          disabled: false,
        },
        { url: ADMIN_PATHS.EXPORT_SETTINGS, title: 'export_settings', Icon: DownloadIcon, disabled: false },
      ],
    };
  }, []);

  const UI_SECTION: AdminMenuNavConfig = useMemo(
    () => ({
      title: 'user_interface',
      action: ADMIN_PORTAL_UI_MENU,
      items: [
        { url: ADMIN_PATHS.MAP, title: 'map_settings', Icon: MapPinIcon, disabled: false },
        { url: ADMIN_PATHS.FILTERS, title: 'filters', Icon: FilterIcon, disabled: false, action: MAP_BASED_FILTERS },
        { url: ADMIN_PATHS.LOOK_AND_FEEL, title: 'look_and_feel', Icon: ImageIcon, disabled: false },
        { url: ADMIN_PATHS.NOTIFICATION_BANNER, title: 'notification_banner', Icon: MegaphoneHollowIcon, disabled: false },
        { url: ADMIN_PATHS.PLUGINS, title: 'plugins', Icon: PlugIcon, disabled: false },
      ],
    }),
    [],
  );

  const USERS_SECTION = useMemo((): AdminMenuNavConfig => {
    return {
      title: 'users',
      action: ADMIN_PORTAL_USERS_MENU,
      items: [{ url: ADMIN_PATHS.USER_REQUESTS, title: 'user_requests', Icon: UserIcon, disabled: false, badge: pendingRequestsCount }],
    };
  }, [pendingRequestsCount]);

  const LEGAL_SECTION: AdminMenuNavConfig = useMemo(
    () => ({
      title: 'legal',
      action: ADMIN_PORTAL_LEGAL_MENU,
      items: [
        {
          url: ADMIN_PATHS.TERMS_AND_CONDITIONS,
          title: 'terms_and_conditions',
          Icon: AwardIcon,
          disabled: false,
          showMarker: !hasTextContent(themeConfig.termsAndConditionsHtml),
        },
        {
          url: ADMIN_PATHS.PRIVACY_POLICY,
          title: 'privacy_policy',
          Icon: LockIcon,
          disabled: false,
          showMarker: !hasTextContent(themeConfig.privacyPolicyHtml),
        },
      ],
    }),
    [themeConfig.privacyPolicyHtml, themeConfig.termsAndConditionsHtml],
  );

  const navConfig = useMemo(
    (): AdminMenuNavConfig[] =>
      [DATA_SECTION, UI_SECTION, USERS_SECTION, LEGAL_SECTION]
        .map(section => ({ ...section, items: section.items.filter(item => can(item.action ?? section.action)) }))
        .filter(section => section.items.length > 0),
    [can, DATA_SECTION, UI_SECTION, USERS_SECTION, LEGAL_SECTION],
  );

  return (
    <aside
      data-testid="sh-admin-sidebar"
      className={classnames(styles.AdminSidebar, {
        [styles.Collapsed]: isCollapsed,
      })}
    >
      <div className={styles.Content}>
        <div className={styles.ContentTop}>
          <div className={styles.Collapser} onClick={() => setIsCollapsed(prev => !prev)}>
            <SeparateIcon />
          </div>
          {navConfig.map(({ title, items }) => (
            <div key={title} className={styles.LinksSection}>
              <h3 className={styles.LinksSectionTitle}>{t(`sidebar.sections.${title}`)}</h3>
              <nav data-testid={`sh-admin-sidebarlinks-${title}`} className={styles.Links}>
                {items.map(({ url, Icon, title, disabled, showMarker, badge }) => {
                  return (
                    <NavLink
                      data-testid="sh-admin-sidebarlink"
                      key={url}
                      to={url}
                      aria-disabled={disabled}
                      aria-label={badge ? t('sidebar.with_pending_count', { title: t(`sidebar.menu.${title}`), count: badge }) : undefined}
                      className={({ isActive }) =>
                        classnames(styles.Link, {
                          [styles.Active]: isActive,
                          [styles.NavLinkDisabled]: disabled,
                          [styles.Marked]: showMarker,
                          // Collapsed, the title and the badge are hidden: a dot on the icon says there is something to see
                          [styles.HasBadge]: !!badge,
                        })
                      }
                    >
                      <span className={styles.LinkWrapper}>
                        <Icon className={styles.LinkIcon} />
                      </span>
                      {!isCollapsed && <span className={styles.LinkTitle}>{t(`sidebar.menu.${title}`)}</span>}
                      {!isCollapsed && !!badge && (
                        // Read out as part of the link's name instead
                        <span data-testid="sh-admin-sidebarlink-badge" className={styles.Badge} aria-hidden="true">
                          {badge > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : badge}
                        </span>
                      )}
                    </NavLink>
                  );
                })}
              </nav>
            </div>
          ))}
        </div>
        <div className={styles.ContentBottom}>
          <div data-testid="sh-admin-sidebar-logout" className={styles.Logout} onClick={handleLogout}>
            <LogoutIcon />
            {!isCollapsed && <span className={styles.LogoutText}>{t('sidebar.logout')}</span>}
          </div>
        </div>
      </div>
    </aside>
  );
}
