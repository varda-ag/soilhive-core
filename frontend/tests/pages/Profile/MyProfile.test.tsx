import { fireEvent, render, screen } from '@testing-library/react';
import { MyProfile } from '../../../src/pages/Profile/MyProfile/MyProfile';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));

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
    const openAccountPage = jest.fn();

    const renderSignedIn = (links: typeof mockLinks) => {
      mockLinks = links;
      (useAuthContext as jest.Mock).mockReturnValue({ user: { profile: PROFILE }, openAccountPage });
      render(<MyProfile />);
    };

    // The server gives '' for a variable that is not set
    it.each([{}, { edit: '', password: '', delete: '' }])('shows none with none set: %j', links => {
      renderSignedIn(links);

      expect(screen.queryAllByRole('button')).toHaveLength(0);
    });

    it('shows none without a sign-in at an identity provider', () => {
      mockLinks = LINKS;
      (useAuthContext as jest.Mock).mockReturnValue({ user: { profile: PROFILE } });
      render(<MyProfile />);

      expect(screen.queryAllByRole('button')).toHaveLength(0);
    });

    it.each([
      ['edit', 'Edit my personal data'],
      ['password', 'Change password'],
      ['delete', 'Delete account'],
    ] as const)('opens the %s link, shown alone when only that one is set', (key, name) => {
      renderSignedIn({ [key]: LINKS[key] });

      const button = screen.getByRole('button', { name });
      expect(screen.getAllByRole('button')).toEqual([button]);
      expect(openAccountPage).not.toHaveBeenCalled();

      fireEvent.click(button);
      expect(openAccountPage.mock.calls).toEqual([[LINKS[key]]]);
    });
  });
});
