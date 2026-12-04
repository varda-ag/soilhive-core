import { render } from '@testing-library/react';
import { useRef } from 'react';
import { useParentFrameHeight } from 'hooks/useParentFrameHeight';
import { isInIframe } from 'utilities/embedding';

jest.mock('utilities/embedding', () => ({
  ...jest.requireActual('utilities/embedding'),
  isInIframe: jest.fn(),
}));

let resizeCallback: () => void;
const disconnect = jest.fn();

class ResizeObserverStub {
  constructor(callback: () => void) {
    resizeCallback = callback;
  }
  observe() {}
  disconnect = disconnect;
}

const Page = () => {
  const ref = useRef<HTMLDivElement>(null);
  useParentFrameHeight(ref);
  return <div ref={ref} data-testid="page" />;
};

const setHeight = (element: HTMLElement, height: number) =>
  jest.spyOn(element, 'getBoundingClientRect').mockReturnValue({ height } as DOMRect);

describe('useParentFrameHeight', () => {
  let postMessage: jest.SpyInstance;

  beforeEach(() => {
    (globalThis as any).ResizeObserver = ResizeObserverStub;
    postMessage = jest.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
  });

  afterEach(() => {
    delete (globalThis as any).ResizeObserver;
    jest.restoreAllMocks();
    disconnect.mockClear();
  });

  it('posts nothing outside an iframe', () => {
    (isInIframe as jest.Mock).mockReturnValue(false);
    render(<Page />);

    expect(postMessage).not.toHaveBeenCalled();
  });

  it('posts the height when shown and each time it changes, in whole pixels', () => {
    (isInIframe as jest.Mock).mockReturnValue(true);
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 1200.2 } as DOMRect);
    const { getByTestId } = render(<Page />);

    expect(postMessage).toHaveBeenLastCalledWith({ type: 'soilhive:resize', height: 1201 }, '*');

    setHeight(getByTestId('page'), 1800);
    resizeCallback();
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'soilhive:resize', height: 1800 }, '*');
    expect(postMessage).toHaveBeenCalledTimes(2);
  });

  it('does not post the same height twice', () => {
    (isInIframe as jest.Mock).mockReturnValue(true);
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 900 } as DOMRect);
    render(<Page />);

    resizeCallback();
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('stops watching once gone', () => {
    (isInIframe as jest.Mock).mockReturnValue(true);
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 900 } as DOMRect);
    const { unmount } = render(<Page />);

    unmount();
    expect(disconnect).toHaveBeenCalled();
  });
});
