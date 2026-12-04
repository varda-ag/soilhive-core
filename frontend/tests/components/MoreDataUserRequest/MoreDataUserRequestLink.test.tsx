import { fireEvent, render, screen } from '@testing-library/react';
import { MoreDataUserRequestContext } from 'components/MoreDataUserRequest/MoreDataUserRequestContext';
import { MoreDataUserRequestLink } from 'components/MoreDataUserRequest/MoreDataUserRequestLink/MoreDataUserRequestLink';
import useTheme from 'hooks/useTheme';

jest.mock('hooks/useTheme', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const mockSwitches = (userRequests?: Record<string, boolean>) => (useTheme as jest.Mock).mockReturnValue({ themeConfig: { userRequests } });

const renderLink = (openRequest?: () => void) =>
  render(
    <MoreDataUserRequestContext.Provider value={openRequest}>
      <MoreDataUserRequestLink label="Ask for data in this location" />
    </MoreDataUserRequestContext.Provider>,
  );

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
    const { container } = renderLink(jest.fn());

    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing where no page holds the request form', () => {
    mockSwitches({ moreData: true });
    const { container } = renderLink(undefined);

    expect(container).toBeEmptyDOMElement();
  });

  it('opens the request form the page holds, while the service takes requests', () => {
    mockSwitches({ moreData: true });
    const openRequest = jest.fn();
    renderLink(openRequest);

    fireEvent.click(screen.getByRole('button', { name: /Ask for data in this location/ }));

    expect(openRequest).toHaveBeenCalledTimes(1);
  });
});
