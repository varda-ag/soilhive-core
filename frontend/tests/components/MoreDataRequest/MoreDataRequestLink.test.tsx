import { fireEvent, render, screen } from '@testing-library/react';
import { MoreDataRequestLink } from 'components/MoreDataRequest/MoreDataRequestLink/MoreDataRequestLink';
import useTheme from 'hooks/useTheme';

jest.mock('hooks/useTheme', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('components/MoreDataRequest/MoreDataRequest/MoreDataRequest', () => ({
  MoreDataRequest: ({ onClose }: any) => <div data-testid="more-data-request" onClick={onClose} />,
}));

const mockSwitches = (userRequests?: Record<string, boolean>) => (useTheme as jest.Mock).mockReturnValue({ themeConfig: { userRequests } });

describe('MoreDataRequestLink', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ['no switches', undefined],
    ['the switch off', { moreData: false }],
    ['only other kinds on', { wrongData: true, suggestion: true }],
  ])('renders nothing with %s', (_, userRequests) => {
    mockSwitches(userRequests);
    const { container } = render(<MoreDataRequestLink label="Ask for data in this location" />);

    expect(container).toBeEmptyDOMElement();
  });

  it('opens a request while the service takes them, and closes it', () => {
    mockSwitches({ moreData: true });
    render(<MoreDataRequestLink label="Ask for data in this location" />);
    expect(screen.queryByTestId('more-data-request')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Ask for data in this location/ }));
    expect(screen.getByTestId('more-data-request')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('more-data-request'));
    expect(screen.queryByTestId('more-data-request')).not.toBeInTheDocument();
  });
});
