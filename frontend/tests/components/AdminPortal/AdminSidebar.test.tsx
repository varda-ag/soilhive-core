import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { AdminSidebar } from 'components/AdminPortal/AdminSidebar/AdminSidebar';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';
import {
  ADMIN_PORTAL_DATA_MENU,
  ADMIN_PORTAL_LEGAL_MENU,
  ADMIN_PORTAL_UI_MENU,
  ADMIN_PORTAL_USERS_MENU,
  MAP_BASED_FILTERS,
  useEntitlements,
} from 'hooks/useEntitlementsHook';
import useTheme from 'hooks/useTheme';
import { useAdminPendingRequestsCount } from 'hooks/useAdminPendingRequestsCount';
import { ADMIN_ROOT } from '../../../src/configuration/admin';

const navigateMock = jest.fn();
jest.mock('../../../src/auth/AuthContextProvider', () => ({
  useAuthContext: jest.fn(),
}));

jest.mock('react-router', () => {
  const actual = jest.requireActual('react-router');
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

jest.mock('hooks/useEntitlementsHook', () => ({
  __esModule: true,
  ADMIN_PORTAL_DATA_MENU: 0,
  ADMIN_PORTAL_UI_MENU: 1,
  ADMIN_PORTAL_LEGAL_MENU: 2,
  ADMIN_PORTAL_USERS_MENU: 3,
  MAP_BASED_FILTERS: 4,
  useEntitlements: jest.fn(),
}));

jest.mock('hooks/useTheme', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('hooks/useAdminPendingRequestsCount', () => ({ useAdminPendingRequestsCount: jest.fn() }));

const ALL_PERMISSIONS = [ADMIN_PORTAL_DATA_MENU, ADMIN_PORTAL_UI_MENU, ADMIN_PORTAL_USERS_MENU, ADMIN_PORTAL_LEGAL_MENU, MAP_BASED_FILTERS];
// Mirrors what the 'data-admin' role is granted in ENTITLEMENT_MATRIX.
const DATA_ADMIN_PERMISSIONS = [ADMIN_PORTAL_DATA_MENU, ADMIN_PORTAL_USERS_MENU, MAP_BASED_FILTERS];

function mockPermissions(permissions: number[]) {
  (useEntitlements as jest.Mock).mockReturnValue({
    can: (permission: number) => permissions.includes(permission),
  });
}

function getLinkTitles(section: string) {
  return Array.from(
    screen.getByTestId(`sh-admin-sidebarlinks-${section}`).querySelectorAll('[data-testid="sh-admin-sidebarlink"] .LinkTitle'),
  ).map(link => link.textContent);
}

function renderSidebar(initialPath = `${ADMIN_ROOT}/terms-and-conditions`) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AdminSidebar />
    </MemoryRouter>,
  );
}

describe('AdminSidebar', () => {
  const logoutMock = jest.fn();

  beforeEach(() => {
    mockPermissions(ALL_PERMISSIONS);
    (useAdminPendingRequestsCount as jest.Mock).mockReturnValue(0);

    (useAuthContext as jest.Mock).mockReturnValue({
      logout: logoutMock,
    });

    (useTheme as jest.Mock).mockReturnValue({
      themeConfig: { termsAndConditionsHtml: '<p>Terms</p>', privacyPolicyHtml: '<p>Privacy</p>' },
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('renders sidebar for user with all permissions and matches snapshot', () => {
    const { container } = renderSidebar();

    expect(screen.getByTestId('sh-admin-sidebar')).toBeInTheDocument();
    expect(screen.getAllByTestId('sh-admin-sidebarlink')).toHaveLength(10);
    expect(container).toMatchSnapshot();
  });

  it('renders the four sections in order: data, user interface, users, legal', () => {
    renderSidebar();

    expect(screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual([
      'Data',
      'User interface',
      'Users',
      'Legal',
    ]);
    expect(getLinkTitles('data')).toEqual(['Datasets publication', 'Export settings']);
    expect(getLinkTitles('user_interface')).toEqual(['Map settings', 'Map-based filters', 'Look & Feel', 'Notification Banner', 'Plugins']);
    expect(getLinkTitles('users')).toEqual(['User requests']);
    expect(getLinkTitles('legal')).toEqual(['Terms of use', 'Privacy policy']);
  });

  it('renders sidebar for data-admin permissions and matches snapshot', () => {
    mockPermissions(DATA_ADMIN_PERMISSIONS);
    const { container } = renderSidebar(`${ADMIN_ROOT}/datasets`);

    expect(screen.getAllByTestId('sh-admin-sidebarlink')).toHaveLength(4);
    expect(screen.queryByTestId('sh-admin-sidebarlinks-legal')).not.toBeInTheDocument();
    expect(container).toMatchSnapshot();
  });

  it('shows only map-based filters in the user interface section for data-admin', () => {
    mockPermissions(DATA_ADMIN_PERMISSIONS);
    renderSidebar(`${ADMIN_ROOT}/datasets`);

    expect(getLinkTitles('user_interface')).toEqual(['Map-based filters']);
  });

  it('hides map-based filters when the user has the UI menu permission but not MAP_BASED_FILTERS', () => {
    mockPermissions([ADMIN_PORTAL_UI_MENU]);
    renderSidebar();

    expect(getLinkTitles('user_interface')).toEqual(['Map settings', 'Look & Feel', 'Notification Banner', 'Plugins']);
  });

  it('hides a section when the user can see none of its items', () => {
    mockPermissions([ADMIN_PORTAL_LEGAL_MENU]);
    renderSidebar();

    expect(screen.getByTestId('sh-admin-sidebarlinks-legal')).toBeInTheDocument();
    expect(screen.queryByTestId('sh-admin-sidebarlinks-data')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sh-admin-sidebarlinks-user_interface')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sh-admin-sidebarlinks-users')).not.toBeInTheDocument();
  });

  it('renders translated link titles and logout title when expanded', () => {
    renderSidebar();

    expect(screen.getAllByTestId('sh-admin-sidebarlink')).toHaveLength(10);
    expect(screen.getByText('Terms of use')).toBeInTheDocument();
    expect(screen.getByText('Privacy policy')).toBeInTheDocument();
    expect(screen.getByText('Notification Banner')).toBeInTheDocument();
    expect(screen.getByText('Map settings')).toBeInTheDocument();
    expect(screen.getByText('Look & Feel')).toBeInTheDocument();
    expect(screen.getByText('Plugins')).toBeInTheDocument();
    expect(screen.getByText('Datasets publication')).toBeInTheDocument();
    expect(screen.getByText('Map-based filters')).toBeInTheDocument();
    expect(screen.getByText('Export settings')).toBeInTheDocument();
    expect(screen.getByText('User requests')).toBeInTheDocument();

    expect(screen.getByTestId('sh-admin-sidebar-logout')).toBeInTheDocument();
    expect(screen.getByText('Logout')).toBeInTheDocument();
  });

  it('collapses sidebar and hides link/logout text', () => {
    const { container } = renderSidebar();

    fireEvent.click(container.querySelector('.Collapser') as Element);

    expect(screen.getAllByTestId('sh-admin-sidebarlink')).toHaveLength(10);
    expect(screen.queryByText('Terms of use')).not.toBeInTheDocument();
    expect(screen.queryByText('Privacy policy')).not.toBeInTheDocument();
    expect(screen.queryByText('Notification Banner')).not.toBeInTheDocument();
    expect(screen.queryByText('Map settings')).not.toBeInTheDocument();
    expect(screen.queryByText('Look & Feel')).not.toBeInTheDocument();
    expect(screen.queryByText('Plugins')).not.toBeInTheDocument();
    expect(screen.queryByText('Datasets publication')).not.toBeInTheDocument();
    expect(screen.queryByText('Map-based filters')).not.toBeInTheDocument();
    expect(screen.queryByText('Export settings')).not.toBeInTheDocument();
    expect(screen.queryByText('User requests')).not.toBeInTheDocument();

    expect(screen.getByTestId('sh-admin-sidebar-logout')).toBeInTheDocument();
    expect(screen.queryByText('Logout')).not.toBeInTheDocument();

    expect(screen.getByTestId('sh-admin-sidebar')).toHaveClass('Collapsed');
  });

  it('expands sidebar again after second click', () => {
    const { container } = renderSidebar();

    const collapser = container.querySelector('.Collapser') as Element;

    fireEvent.click(collapser);
    fireEvent.click(collapser);

    expect(screen.getByText('Terms of use')).toBeInTheDocument();
    expect(screen.getByText('Logout')).toBeInTheDocument();
  });

  it('calls logout and navigates to homepage on logout click', () => {
    const { container } = renderSidebar();

    fireEvent.click(container.querySelector('.Logout') as Element);

    expect(logoutMock).toHaveBeenCalledTimes(1);
    expect(navigateMock).toHaveBeenCalledWith('/');
  });

  it('Terms link has Marked class when termsAndConditionsHtml is empty', () => {
    (useTheme as jest.Mock).mockReturnValue({
      themeConfig: { termsAndConditionsHtml: '', privacyPolicyHtml: '<p>Privacy</p>' },
    });
    renderSidebar();
    const termsLink = screen.getByText('Terms of use').closest('[data-testid="sh-admin-sidebarlink"]');
    expect(termsLink).toHaveClass('Marked');
  });

  it('Terms link does not have Marked class when termsAndConditionsHtml has content', () => {
    renderSidebar();
    const termsLink = screen.getByText('Terms of use').closest('[data-testid="sh-admin-sidebarlink"]');
    expect(termsLink).not.toHaveClass('Marked');
  });

  it('Privacy policy link has Marked class when privacyPolicyHtml is empty', () => {
    (useTheme as jest.Mock).mockReturnValue({
      themeConfig: { termsAndConditionsHtml: '<p>Terms</p>', privacyPolicyHtml: '' },
    });
    renderSidebar();
    const privacyLink = screen.getByText('Privacy policy').closest('[data-testid="sh-admin-sidebarlink"]');
    expect(privacyLink).toHaveClass('Marked');
  });

  it('Privacy policy link does not have Marked class when privacyPolicyHtml has content', () => {
    renderSidebar();
    const privacyLink = screen.getByText('Privacy policy').closest('[data-testid="sh-admin-sidebarlink"]');
    expect(privacyLink).not.toHaveClass('Marked');
  });

  describe('pending requests badge', () => {
    const userRequestsLink = () => screen.getByText('User requests').closest('[data-testid="sh-admin-sidebarlink"]') as HTMLElement;

    it('reads the count only when the user may see the Users section', () => {
      renderSidebar();
      expect(useAdminPendingRequestsCount).toHaveBeenLastCalledWith(true);

      mockPermissions([ADMIN_PORTAL_LEGAL_MENU]);
      renderSidebar();
      expect(useAdminPendingRequestsCount).toHaveBeenLastCalledWith(false);
    });

    it('shows the count after the User requests title, and names the link by it', () => {
      (useAdminPendingRequestsCount as jest.Mock).mockReturnValue(3);
      renderSidebar();

      const badge = screen.getByTestId('sh-admin-sidebarlink-badge');
      expect(badge).toHaveTextContent('3');
      expect(userRequestsLink()).toContainElement(badge);
      expect(userRequestsLink()).toHaveAttribute('aria-label', '{{title}}, {{count}} pending');
      expect(screen.getAllByTestId('sh-admin-sidebarlink-badge')).toHaveLength(1);
    });

    it('shows no badge when nothing is pending', () => {
      renderSidebar();

      expect(screen.queryByTestId('sh-admin-sidebarlink-badge')).not.toBeInTheDocument();
      expect(userRequestsLink()).not.toHaveAttribute('aria-label');
      expect(userRequestsLink()).not.toHaveClass('HasBadge');
    });

    it('shows 99+ above 99', () => {
      (useAdminPendingRequestsCount as jest.Mock).mockReturnValue(120);
      renderSidebar();

      expect(screen.getByTestId('sh-admin-sidebarlink-badge')).toHaveTextContent('99+');
    });

    it('hides the badge when collapsed, leaving a dot on the icon', () => {
      (useAdminPendingRequestsCount as jest.Mock).mockReturnValue(3);
      const { container } = renderSidebar();

      fireEvent.click(container.querySelector('.Collapser') as Element);

      expect(screen.queryByTestId('sh-admin-sidebarlink-badge')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: '{{title}}, {{count}} pending' })).toHaveClass('HasBadge');
    });
  });
});
