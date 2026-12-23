import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { ProfileSidebar } from 'components/Profile/ProfileSidebar/ProfileSidebar';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';
import useDevice from 'hooks/useDevice';

const navigateMock = jest.fn();

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));
jest.mock('hooks/useDevice', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('react-router', () => ({ ...jest.requireActual('react-router'), useNavigate: () => navigateMock }));

const logout = jest.fn();

function Location() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

const renderSidebar = () =>
  render(
    <MemoryRouter initialEntries={['/profile/data-requests/additional-data']}>
      <ProfileSidebar />
      <main data-testid="page">The open page</main>
      <Location />
    </MemoryRouter>,
  );

const menu = () => screen.getByTestId('sh-profile-sidebar');
const toggle = () => screen.getByRole('button', { name: /the menu$/ });

describe('ProfileSidebar', () => {
  beforeEach(() => {
    (useAuthContext as jest.Mock).mockReturnValue({ logout });
    (useDevice as jest.Mock).mockReturnValue({ isMobileLayout: false });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("lists the user's pages under Personal settings and Data, the open one marked, then Logout", () => {
    renderSidebar();

    const links = screen.getAllByTestId('sh-profile-sidebarlink');
    expect(links.map(link => [link.querySelector('.LinkTitle')?.textContent, link.getAttribute('href')])).toEqual([
      ['My Profile', '/profile/my-profile'],
      ['My saved searches', '/profile/saved-searches'],
      ['My data requests', '/profile/data-requests'],
    ]);
    expect(screen.getByTestId('sh-profile-sidebarlinks-personal-settings')).toHaveAccessibleName('Personal settings');
    expect(screen.getByTestId('sh-profile-sidebarlinks-data')).toHaveAccessibleName('Data');
    // A tab of the requests keeps their item marked
    expect(links[2]).toHaveClass('Active');
    expect(links[0]).not.toHaveClass('Active');
    expect(links[1]).not.toHaveClass('Active');
    expect(screen.getByTestId('sh-profile-sidebar-logout')).toHaveTextContent('Logout');
  });

  it('starts collapsed to its icons on a phone', () => {
    (useDevice as jest.Mock).mockReturnValue({ isMobileLayout: true });
    renderSidebar();

    expect(screen.getByTestId('sh-profile-sidebar')).toHaveClass('Collapsed');
    expect(screen.getByRole('link', { name: /My saved searches/ })).toBeInTheDocument();
  });

  describe('opened on a phone, where it lies over the page', () => {
    beforeEach(() => {
      (useDevice as jest.Mock).mockReturnValue({ isMobileLayout: true });
    });

    it('closes once a page is picked', () => {
      renderSidebar();
      fireEvent.click(toggle());
      expect(menu()).not.toHaveClass('Collapsed');

      fireEvent.click(screen.getByRole('link', { name: /My saved searches/ }));

      expect(screen.getByTestId('location')).toHaveTextContent('/profile/saved-searches');
      expect(menu()).toHaveClass('Collapsed');
    });

    it('closes when the open page is picked again', () => {
      renderSidebar();
      fireEvent.click(toggle());

      fireEvent.click(screen.getByRole('link', { name: /My data requests/ }));

      expect(menu()).toHaveClass('Collapsed');
    });

    it('closes when the page beside it is tapped', () => {
      renderSidebar();
      fireEvent.click(toggle());

      fireEvent.mouseDown(screen.getByTestId('page'));
      fireEvent.touchStart(screen.getByTestId('page'));

      expect(menu()).toHaveClass('Collapsed');
    });

    it('stays open while tapped inside, and closes from its toggle', () => {
      renderSidebar();
      fireEvent.click(toggle());

      fireEvent.mouseDown(screen.getByRole('heading', { name: 'Data' }));
      expect(menu()).not.toHaveClass('Collapsed');

      fireEvent.click(toggle());
      expect(menu()).toHaveClass('Collapsed');
    });
  });

  it('keeps its state on a desktop when a page is picked or the page is clicked', () => {
    renderSidebar();

    fireEvent.click(screen.getByRole('link', { name: /My saved searches/ }));
    fireEvent.mouseDown(screen.getByTestId('page'));
    expect(menu()).not.toHaveClass('Collapsed');

    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('link', { name: /My data requests/ }));
    fireEvent.mouseDown(screen.getByTestId('page'));
    expect(menu()).toHaveClass('Collapsed');
  });

  it('logs out and goes home', () => {
    renderSidebar();

    fireEvent.click(screen.getByTestId('sh-profile-sidebar-logout'));

    expect(logout).toHaveBeenCalledTimes(1);
    expect(navigateMock).toHaveBeenCalledWith('/');
  });
});
