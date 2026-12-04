import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { Profile } from '../../../src/pages/Profile/Profile';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';
import { AuthModes } from '../../../src/auth/types';

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));

jest.mock('components/SignInPrompt/SignInPrompt', () => ({
  SignInPrompt: ({ title }: { title: string }) => <div data-testid="sign-in-prompt">{title}</div>,
}));

jest.mock('../../../src/pages/Profile/DataRequests/MyPrivateDatasetRequests/MyPrivateDatasetRequests', () => ({
  MyPrivateDatasetRequests: () => <div data-testid="my-private-dataset-requests" />,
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

  it("opens on the user's requests for private datasets", () => {
    renderProfile();

    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
    expect(screen.getByRole('heading', { name: 'My data requests' })).toBeInTheDocument();
    expect(screen.getByText(/From here, you can view your requests for access to private datasets/)).toBeInTheDocument();
    expect(screen.getByTestId('my-private-dataset-requests')).toBeInTheDocument();
  });

  it('shows the Private datasets tab as the open one', () => {
    renderProfile('/profile/data-requests');

    const tab = screen.getByRole('button', { name: 'Private datasets' });
    expect(tab.className).toContain('TabActive');
    fireEvent.click(tab);
    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
  });

  it.each(['/profile/unknown', '/profile/data-requests/unknown'])('sends an unknown address %s back to the requests', path => {
    renderProfile(path);

    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
  });

  // On the same URL, so a sign-in comes back to it
  it('asks a signed-out visitor to log in', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ ...signedIn, isAuthenticated: false });
    renderProfile('/profile/data-requests/private-datasets');

    expect(screen.getByTestId('sign-in-prompt')).toHaveTextContent('Log in to use {{name}}');
    expect(screen.getByTestId('location')).toHaveTextContent('/profile/data-requests/private-datasets');
    expect(screen.queryByTestId('my-private-dataset-requests')).not.toBeInTheDocument();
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
