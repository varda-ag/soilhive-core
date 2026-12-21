import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ProfileSidebar } from 'components/Profile/ProfileSidebar/ProfileSidebar';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';
import useDevice from 'hooks/useDevice';

const navigateMock = jest.fn();

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));
jest.mock('hooks/useDevice', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('react-router', () => ({ ...jest.requireActual('react-router'), useNavigate: () => navigateMock }));

const logout = jest.fn();

const renderSidebar = () =>
  render(
    <MemoryRouter initialEntries={['/profile/data-requests/additional-data']}>
      <ProfileSidebar />
    </MemoryRouter>,
  );

describe('ProfileSidebar', () => {
  beforeEach(() => {
    (useAuthContext as jest.Mock).mockReturnValue({ logout });
    (useDevice as jest.Mock).mockReturnValue({ isMobileLayout: false });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // No My Profile yet: its page has no backend (SP-6151)
  it("lists the user's pages under Data, the open one marked, then Logout", () => {
    renderSidebar();

    const links = screen.getAllByTestId('sh-profile-sidebarlink');
    expect(links.map(link => [link.querySelector('.LinkTitle')?.textContent, link.getAttribute('href')])).toEqual([
      ['My saved searches', '/profile/saved-searches'],
      ['My data requests', '/profile/data-requests'],
    ]);
    expect(screen.getByTestId('sh-profile-sidebarlinks-data')).toHaveAccessibleName('Data');
    // A tab of the requests keeps their item marked
    expect(links[1]).toHaveClass('Active');
    expect(links[0]).not.toHaveClass('Active');
    expect(screen.getByTestId('sh-profile-sidebar-logout')).toHaveTextContent('Logout');
  });

  it('starts collapsed to its icons on a phone', () => {
    (useDevice as jest.Mock).mockReturnValue({ isMobileLayout: true });
    renderSidebar();

    expect(screen.getByTestId('sh-profile-sidebar')).toHaveClass('Collapsed');
    expect(screen.getByRole('link', { name: 'My saved searches' })).toBeInTheDocument();
  });

  it('logs out and goes home', () => {
    renderSidebar();

    fireEvent.click(screen.getByTestId('sh-profile-sidebar-logout'));

    expect(logout).toHaveBeenCalledTimes(1);
    expect(navigateMock).toHaveBeenCalledWith('/');
  });
});
