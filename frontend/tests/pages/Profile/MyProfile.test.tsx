import { render, screen } from '@testing-library/react';
import { MyProfile } from '../../../src/pages/Profile/MyProfile/MyProfile';
import { useAuthContext } from '../../../src/auth/AuthContextProvider';

jest.mock('../../../src/auth/AuthContextProvider', () => ({ useAuthContext: jest.fn() }));

const PROFILE = {
  given_name: 'Jane',
  family_name: 'Doe',
  user_organisation: 'Mentrida University',
  email: 'jane@example.org',
};

describe('MyProfile', () => {
  afterEach(() => {
    jest.clearAllMocks();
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
});
