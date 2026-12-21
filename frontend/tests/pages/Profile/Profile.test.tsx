import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { Profile } from '../../../src/pages/Profile/Profile';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';
import { AuthModes } from '../../../src/auth/types';

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));

jest.mock('components/SignInPrompt/SignInPrompt', () => ({
  SignInPrompt: ({ title }: { title: string }) => <div data-testid="sign-in-prompt">{title}</div>,
}));

jest.mock('components/Profile/ProfileSidebar/ProfileSidebar', () => ({
  ProfileSidebar: () => <nav data-testid="profile-sidebar" />,
}));

jest.mock('../../../src/pages/Profile/SavedSearches/SavedSearches', () => ({
  SavedSearches: () => <div data-testid="saved-searches" />,
}));

jest.mock('../../../src/pages/Profile/DataRequests/MyPrivateDatasetRequests/MyPrivateDatasetRequests', () => ({
  MyPrivateDatasetRequests: () => <div data-testid="my-private-dataset-requests" />,
}));

jest.mock('../../../src/pages/Profile/DataRequests/MyAdditionalDataRequests/MyAdditionalDataRequests', () => ({
  MyAdditionalDataRequests: () => <div data-testid="my-additional-data-requests" />,
}));

function Location() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

const renderProfile = (path = '/profile') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/profile/*" element={<Profile />} />
        <Route path="/" element={<div data-testid="home" />} />
      </Routes>
      <Location />
    </MemoryRouter>,
  );

const signedIn = { isLoading: false, isAuthenticated: true, authMode: AuthModes.OIDC };

describe('Profile', () => {
  beforeEach(() => {
    (useAuthContext as jest.Mock).mockReturnValue(signedIn);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // Where "Go to profile page" sends people after an access request, in core and in plugins, to
  // see its status
  it("opens on the user's requests for private datasets, the menu beside them", () => {
    renderProfile();

    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
    expect(screen.getByTestId('profile-sidebar')).toBeInTheDocument();
    expect(screen.getByRole('main')).toContainElement(screen.getByTestId('my-private-dataset-requests'));
  });

  it("opens the user's saved searches on their own address", () => {
    renderProfile('/profile/saved-searches');

    expect(screen.getByTestId('saved-searches')).toBeInTheDocument();
    expect(screen.getByTestId('profile-sidebar')).toBeInTheDocument();
  });

  it("opens the user's requests for private datasets from the requests' own address", () => {
    renderProfile('/profile/data-requests');

    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
    expect(screen.getByTestId('profile-sidebar')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'My data requests' })).toBeInTheDocument();
    // No list of statuses, which differ from tab to tab
    expect(
      screen.getByText(
        'From here, you can view your requests for access to private datasets and/or additional soil data, along with their status and any messages left by the administrator regarding them.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('my-private-dataset-requests')).toBeInTheDocument();
  });

  it('shows the Private datasets tab as the open one', () => {
    renderProfile('/profile/data-requests');

    const tab = screen.getByRole('button', { name: 'Private datasets' });
    expect(tab.className).toContain('TabActive');
    fireEvent.click(tab);
    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
  });

  it('opens the Additional data tab on its own address, and from its tab', () => {
    renderProfile('/profile/data-requests/additional-data');

    expect(screen.getByTestId('my-additional-data-requests')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Additional data' }).className).toContain('TabActive');

    fireEvent.click(screen.getByRole('button', { name: 'Private datasets' }));
    expect(screen.getByTestId('my-private-dataset-requests')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Additional data' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/additional-data');
    expect(screen.getByTestId('my-additional-data-requests')).toBeInTheDocument();
  });

  it('sends an unknown address back to the requests', () => {
    renderProfile('/profile/unknown');

    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
  });

  it("sends an unknown address under the requests back to the requests' first tab", () => {
    renderProfile('/profile/data-requests/unknown');

    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
  });

  // On the same URL, so a sign-in comes back to it
  it('asks a signed-out visitor to log in', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ ...signedIn, isAuthenticated: false });
    renderProfile('/profile/data-requests/private-datasets');

    expect(screen.getByTestId('sign-in-prompt')).toHaveTextContent('Log in to use {{name}}');
    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
    expect(screen.queryByTestId('my-private-dataset-requests')).not.toBeInTheDocument();
    expect(screen.queryByTestId('profile-sidebar')).not.toBeInTheDocument();
  });

  it('shows nothing while the sign-in is being checked', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ ...signedIn, isLoading: true, isAuthenticated: false });
    renderProfile();

    expect(screen.queryByTestId('sign-in-prompt')).not.toBeInTheDocument();
    expect(screen.queryByTestId('my-private-dataset-requests')).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/profile');
  });

  it('goes home when the app has no sign-in at all', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ isLoading: false, isAuthenticated: false, authMode: AuthModes.NONE });
    renderProfile();

    expect(screen.getByTestId('home')).toBeInTheDocument();
  });
});
