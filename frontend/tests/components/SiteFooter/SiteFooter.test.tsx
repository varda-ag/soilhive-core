import { act, render, screen } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { SiteFooter } from 'components/SiteFooter/SiteFooter';

describe('SiteFooter', () => {
  it("shows the copyright, then the app's home URL as a link", () => {
    render(<SiteFooter />);

    expect(screen.getByText(/SoilHive is a Varda Foundation service\./)).toBeInTheDocument();
    // jsdom serves the test document from http://localhost, and APP_BASE_URL is unset
    expect(screen.getByRole('link', { name: 'http://localhost' })).toHaveAttribute('href', 'http://localhost');
  });

  it('takes a class from the page', () => {
    const { container } = render(<SiteFooter className="PageFooter" />);

    expect(container.querySelector('footer')).toHaveClass('Footer', 'PageFooter');
  });

  it('hydrates with no mismatch, then shows the URL only the browser knows', async () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(<SiteFooter />);
    document.body.appendChild(container);
    // With APP_BASE_URL unset the server has no origin to show
    expect(container.querySelector('a')).toBeNull();

    const onRecoverableError = jest.fn();
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <SiteFooter />, { onRecoverableError });
    });

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container.querySelector('a')).toHaveAttribute('href', 'http://localhost');

    act(() => root?.unmount());
    container.remove();
  });
});
