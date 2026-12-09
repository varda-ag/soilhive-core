import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { AccountWidget } from 'components/AccountWidget/AccountWidget';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';
import { useEntitlements } from 'hooks/useEntitlementsHook';
import { useClickAway } from 'react-use';
import { ADMIN_ROOT } from '../../../src/configuration/admin';

jest.mock('react-use', () => ({
  ...jest.requireActual('react-use'),
  useClickAway: jest.fn(),
}));

jest.mock('../../../src/auth/AuthContextProvider', () => ({
  useAuthContext: jest.fn(),
}));

jest.mock('hooks/useEntitlementsHook', () => ({
  ADMIN_PORTAL_ACCESS: 0,
  useEntitlements: jest.fn(),
}));

jest.mock('components/AccountWidget/UserAvatar/UserAvatar', () => ({
  UserAvatar: ({ className }: { className?: string }) => (
    <div data-testid="user-avatar-mock" className={className}>
      UserAvatar
    </div>
  ),
}));

jest.mock('components/AccountWidget/LoginButton/LoginButton', () => ({
  LoginButton: () => <div data-testid="login-button-mock">Login Button</div>,
}));

// In a router, for the Profile link. MemoryRouter adds no element, so the widget stays the container's first child.
const renderWidget = () =>
  render(
    <MemoryRouter>
      <AccountWidget />
    </MemoryRouter>,
  );

function Location() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

describe('AccountWidget', () => {
  const logoutMock = jest.fn();
  let clickAwayHandler: (() => void) | null = null;

  beforeEach(() => {
    clickAwayHandler = null;

    (useClickAway as jest.Mock).mockImplementation((_ref, cb) => {
      clickAwayHandler = cb;
    });

    (useAuthContext as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      user: {
        profile: {
          name: 'Super Admin',
          email: 'superadmin@local',
        },
      },
      authMode: 'password',
      isLoading: false,
      logout: logoutMock,
    });

    (useEntitlements as jest.Mock).mockReturnValue({
      can: jest.fn().mockReturnValue(false),
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('renders null when authMode is none', () => {
    (useAuthContext as jest.Mock).mockReturnValue({
      isAuthenticated: false,
      user: null,
      authMode: 'none',
      isLoading: false,
      logout: logoutMock,
    });

    const { container } = renderWidget();

    expect(container.firstChild).toBeNull();
  });

  it('renders null when loading', () => {
    (useAuthContext as jest.Mock).mockReturnValue({
      isAuthenticated: false,
      user: null,
      authMode: 'password',
      isLoading: true,
      logout: logoutMock,
    });

    const { container } = renderWidget();

    expect(container.firstChild).toBeNull();
  });

  it('renders LoginButton when user is not authenticated', () => {
    (useAuthContext as jest.Mock).mockReturnValue({
      isAuthenticated: false,
      user: null,
      authMode: 'password',
      isLoading: false,
      logout: logoutMock,
    });

    renderWidget();

    expect(screen.getByTestId('login-button-mock')).toBeInTheDocument();
    expect(screen.queryByTestId('sh-ui-accountwidget')).not.toBeInTheDocument();
  });

  it('renders account widget when authenticated', () => {
    renderWidget();

    expect(screen.getByTestId('sh-ui-accountwidget')).toBeInTheDocument();
    expect(screen.getByTestId('sh-ui-accountwidgetbutton')).toBeInTheDocument();
    expect(screen.getByTestId('user-avatar-mock')).toBeInTheDocument();
    expect(screen.queryByText('Super Admin')).not.toBeInTheDocument();
  });

  it('opens menu when widget button is clicked', () => {
    const { container } = renderWidget();

    fireEvent.click(screen.getByTestId('sh-ui-accountwidgetbutton'));

    expect(screen.getByText('Super Admin')).toBeInTheDocument();
    expect(screen.getByText('superadmin@local')).toBeInTheDocument();
    expect(screen.getByText('Log out')).toBeInTheDocument();
    expect(screen.getAllByTestId('user-avatar-mock')).toHaveLength(2);
    expect(container).toMatchSnapshot();
  });

  it('closes menu when widget button is clicked twice', () => {
    renderWidget();

    const button = screen.getByTestId('sh-ui-accountwidgetbutton');

    fireEvent.click(button);
    expect(screen.getByText('Super Admin')).toBeInTheDocument();

    fireEvent.click(button);
    expect(screen.queryByText('Super Admin')).not.toBeInTheDocument();
  });

  it('falls back to email when name is missing', () => {
    (useAuthContext as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      user: {
        profile: {
          email: 'superadmin@local',
        },
      },
      authMode: 'password',
      isLoading: false,
      logout: logoutMock,
    });

    renderWidget();

    fireEvent.click(screen.getByTestId('sh-ui-accountwidgetbutton'));

    expect(screen.getAllByText('superadmin@local')).toHaveLength(2);
  });

  it('opens the profile page in the same tab, closing the menu', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <AccountWidget />
        <Location />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('sh-ui-accountwidgetbutton'));
    const profileLink = screen.getByRole('link', { name: /Profile/ });
    expect(profileLink).toHaveAttribute('href', '/profile');
    expect(profileLink).not.toHaveAttribute('target');

    fireEvent.click(profileLink);

    expect(screen.getByTestId('location')).toHaveTextContent('/profile');
    expect(screen.queryByText('Super Admin')).not.toBeInTheDocument();
  });

  it('shows admin panel link when entitlement is granted', () => {
    (useEntitlements as jest.Mock).mockReturnValue({
      can: () => true,
    });

    renderWidget();

    fireEvent.click(screen.getByTestId('sh-ui-accountwidgetbutton'));

    const adminLink = screen.getByRole('link', { name: /Admin Console/i });
    expect(adminLink).toHaveAttribute('href', ADMIN_ROOT);
    expect(adminLink).toHaveAttribute('target', '_blank');
    expect(adminLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('does not show admin panel link when entitlement is not granted', () => {
    renderWidget();

    fireEvent.click(screen.getByTestId('sh-ui-accountwidgetbutton'));

    expect(screen.queryByRole('link', { name: /Admin Console/i })).not.toBeInTheDocument();
  });

  it('calls logout when logout option is clicked', () => {
    renderWidget();

    fireEvent.click(screen.getByTestId('sh-ui-accountwidgetbutton'));
    fireEvent.click(screen.getByText('Log out'));

    expect(logoutMock).toHaveBeenCalledTimes(1);
  });

  it('closes menu on click away when menu is open', () => {
    renderWidget();

    fireEvent.click(screen.getByTestId('sh-ui-accountwidgetbutton'));
    expect(screen.getByText('Super Admin')).toBeInTheDocument();

    expect(clickAwayHandler).toBeTruthy();

    act(() => {
      clickAwayHandler?.();
    });

    expect(screen.queryByText('Super Admin')).not.toBeInTheDocument();
  });

  it('does not fail on click away when menu is closed', () => {
    renderWidget();

    expect(clickAwayHandler).toBeTruthy();

    act(() => {
      clickAwayHandler?.();
    });

    expect(screen.queryByText('Super Admin')).not.toBeInTheDocument();
  });
});
