import { fireEvent, render, screen } from '@testing-library/react';
import { MoreDataUserRequestLink } from 'components/MoreDataUserRequest/MoreDataUserRequestLink/MoreDataUserRequestLink';
import useTheme from 'hooks/useTheme';

jest.mock('hooks/useTheme', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('components/MoreDataUserRequest/MoreDataUserRequest/MoreDataUserRequest', () => ({
  MoreDataUserRequest: ({ onClose }: any) => <div data-testid="more-data-user-request" onClick={onClose} />,
}));

const mockSwitches = (userRequests?: Record<string, boolean>) => (useTheme as jest.Mock).mockReturnValue({ themeConfig: { userRequests } });

describe('MoreDataUserRequestLink', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ['no switches', undefined],
    ['the switch off', { moreData: false }],
    ['only other kinds on', { wrongData: true, suggestion: true }],
  ])('renders nothing with %s', (_, userRequests) => {
    mockSwitches(userRequests);
    const { container } = render(<MoreDataUserRequestLink label="Ask for data in this location" />);

    expect(container).toBeEmptyDOMElement();
  });

  it('opens a request while the service takes them, and closes it', () => {
    mockSwitches({ moreData: true });
    render(<MoreDataUserRequestLink label="Ask for data in this location" />);
    expect(screen.queryByTestId('more-data-user-request')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Ask for data in this location/ }));
    expect(screen.getByTestId('more-data-user-request')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('more-data-user-request'));
    expect(screen.queryByTestId('more-data-user-request')).not.toBeInTheDocument();
  });
});
