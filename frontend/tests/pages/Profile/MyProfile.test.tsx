import { render, screen } from '@testing-library/react';
import { MyProfile } from '../../../src/pages/Profile/MyProfile/MyProfile';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';
import { refreshAccessToken } from '../../../src/auth/tokenRefresher';

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));
jest.mock('../../../src/auth/tokenRefresher', () => ({ refreshAccessToken: jest.fn() }));

let mockLinks: { edit?: string; password?: string; delete?: string } = {};
jest.mock('utilities/environmentVariables', () => ({
  ...jest.requireActual('utilities/environmentVariables'),
  get IDP_LINK_EDIT_PERSONAL_DATA() {
    return mockLinks.edit;
  },
  get IDP_LINK_CHANGE_PASSWORD() {
    return mockLinks.password;
  },
  get IDP_LINK_DELETE_ACCOUNT() {
    return mockLinks.delete;
  },
}));

const PROFILE = {
  given_name: 'Jane',
  family_name: 'Doe',
  user_organisation: 'Mentrida University',
  email: 'jane@example.org',
};

describe('MyProfile', () => {
  afterEach(() => {
    jest.clearAllMocks();
    mockLinks = {};
  });

  it("shows the user's data from their sign-in, none of it to be changed", () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { profile: PROFILE } });
    render(<MyProfile />);

    expect(screen.getByRole('heading', { name: 'My personal data' })).toBeInTheDocument();
    const fields = screen.getAllByTestId('sh-ui-textinputfield');
    expect(fields.map(field => (field as HTMLInputElement).value)).toEqual(['Jane', 'Doe', 'Mentrida University', 'jane@example.org']);
    fields.forEach(field => expect(field).toBeDisabled());
    expect(screen.getByText('My name')).toBeInTheDocument();
    expect(screen.getByText('My surname')).toBeInTheDocument();
    expect(screen.getByText('My company / Institution')).toBeInTheDocument();
    expect(screen.getByText('My email')).toBeInTheDocument();
  });

  it('leaves a field empty when the sign-in lacks its value', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { profile: { email: PROFILE.email } } });
    render(<MyProfile />);

    const fields = screen.getAllByTestId('sh-ui-textinputfield');
    expect(fields.map(field => (field as HTMLInputElement).value)).toEqual(['', '', '', 'jane@example.org']);
    fields.forEach(field => expect(field).toHaveAttribute('placeholder', ''));
  });

  describe('links to the identity provider', () => {
    const LINKS = {
      edit: 'https://idp.example.com/edit',
      password: 'https://idp.example.com/password',
      delete: 'https://idp.example.com/delete',
    };

    beforeEach(() => {
      (useAuthContext as jest.Mock).mockReturnValue({ user: { profile: PROFILE } });
    });

    // The server gives '' for a variable that is not set
    it.each([{}, { edit: '', password: '', delete: '' }])('shows no link and renews nothing with none set: %j', links => {
      mockLinks = links;
      render(<MyProfile />);

      expect(screen.queryAllByRole('link')).toHaveLength(0);
      expect(refreshAccessToken).not.toHaveBeenCalled();
    });

    it('opens each link in the same tab', () => {
      mockLinks = LINKS;
      render(<MyProfile />);

      expect(screen.getByRole('link', { name: 'Edit my personal data' })).toHaveAttribute('href', LINKS.edit);
      expect(screen.getByRole('link', { name: 'Change password' })).toHaveAttribute('href', LINKS.password);
      expect(screen.getByRole('link', { name: 'Delete account' })).toHaveAttribute('href', LINKS.delete);
      screen.getAllByRole('link').forEach(link => expect(link).not.toHaveAttribute('target'));
    });

    it.each([
      ['edit', 'Edit my personal data'],
      ['password', 'Change password'],
      ['delete', 'Delete account'],
    ] as const)('shows only the %s link when only that one is set', (key, name) => {
      mockLinks = { [key]: LINKS[key] };
      render(<MyProfile />);

      expect(screen.getAllByRole('link')).toEqual([screen.getByRole('link', { name })]);
    });

    it('renews the sign-in once when the data can be edited, to show the new values', () => {
      mockLinks = { edit: LINKS.edit };
      const { rerender } = render(<MyProfile />);
      rerender(<MyProfile />);

      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    });
  });
});
