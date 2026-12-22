import { useState, type FunctionComponent, type SVGProps } from 'react';
import { NavLink } from 'react-router';
import { useTranslation } from 'react-i18next';
import classnames from 'classnames';
import SeparateIcon from 'assets/icons/small-separate-icon.svg?react';
import LogoutIcon from 'assets/icons/logout-icon.svg?react';

import styles from './SideMenu.module.scss';

// Higher counts show as "99+", so the badge keeps its size
const MAX_BADGE_COUNT = 99;

export interface SideMenuItem {
  url: string;
  title: string;
  Icon: FunctionComponent<SVGProps<SVGSVGElement>>;
  disabled?: boolean;
  // A dot on the icon: something there needs the user's attention
  showMarker?: boolean;
  // A count shown after the title, e.g. of pending requests; hidden when 0
  badge?: number;
  // The link's name when the title alone doesn't say enough, e.g. with the badge's count
  ariaLabel?: string;
}

export interface SideMenuSection {
  // Names the section's test id
  key: string;
  title: string;
  items: SideMenuItem[];
}

interface Props {
  sections: SideMenuSection[];
  logoutText: string;
  onLogout: () => void;
  // Given, the menu shows this and reports its toggle through onCollapsedChange, e.g. to close it when
  // it lies over the page. Left out, the menu keeps its own state, open at first.
  isCollapsed?: boolean;
  onCollapsedChange?: (isCollapsed: boolean) => void;
  // Called when one of its links is clicked, the open page's too
  onNavigate?: () => void;
  // The test ids of the menu and its parts start with it
  testId: string;
}

// The menu down the left of the admin portal and of the user's own pages: links in titled sections,
// Logout at the bottom, and a toggle that collapses it to its icons
export function SideMenu({ sections, logoutText, onLogout, isCollapsed: givenIsCollapsed, onCollapsedChange, onNavigate, testId }: Props) {
  const { t } = useTranslation('common');
  const [isOwnCollapsed, setIsOwnCollapsed] = useState(false);
  const isCollapsed = givenIsCollapsed ?? isOwnCollapsed;

  const toggle = () => {
    if (givenIsCollapsed === undefined) setIsOwnCollapsed(!isCollapsed);
    onCollapsedChange?.(!isCollapsed);
  };

  return (
    <aside data-testid={testId} className={classnames(styles.SideMenu, { [styles.Collapsed]: isCollapsed })}>
      <div className={styles.Content}>
        <div className={styles.ContentTop}>
          <button
            type="button"
            className={styles.Collapser}
            aria-label={t(isCollapsed ? 'side_menu.expand' : 'side_menu.collapse')}
            aria-expanded={!isCollapsed}
            onClick={toggle}
          >
            <SeparateIcon />
          </button>
          {sections.map(({ key, title, items }) => (
            <div key={key} className={styles.LinksSection}>
              <h3 className={styles.LinksSectionTitle}>{title}</h3>
              <nav data-testid={`${testId}links-${key}`} className={styles.Links} aria-label={title}>
                {items.map(({ url, Icon, title, disabled, showMarker, badge, ariaLabel }) => (
                  <NavLink
                    data-testid={`${testId}link`}
                    key={url}
                    to={url}
                    aria-disabled={disabled}
                    onClick={onNavigate}
                    // Collapsed, the title is hidden: the link keeps it as its name
                    aria-label={ariaLabel ?? (isCollapsed ? title : undefined)}
                    title={isCollapsed ? title : undefined}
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
                    {!isCollapsed && <span className={styles.LinkTitle}>{title}</span>}
                    {!isCollapsed && !!badge && (
                      // Read out as part of the link's name instead
                      <span data-testid={`${testId}link-badge`} className={styles.Badge} aria-hidden="true">
                        {badge > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : badge}
                      </span>
                    )}
                  </NavLink>
                ))}
              </nav>
            </div>
          ))}
        </div>
        <div className={styles.ContentBottom}>
          <button
            type="button"
            data-testid={`${testId}-logout`}
            className={styles.Logout}
            aria-label={isCollapsed ? logoutText : undefined}
            title={isCollapsed ? logoutText : undefined}
            onClick={onLogout}
          >
            <LogoutIcon />
            {!isCollapsed && <span className={styles.LogoutText}>{logoutText}</span>}
          </button>
        </div>
      </div>
    </aside>
  );
}
