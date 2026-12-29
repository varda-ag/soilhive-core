import { render, screen, fireEvent } from '@testing-library/react';
import { Button } from 'components/UI/Button/Button';

jest.mock('react-router', () => ({
  Link: ({ to, children, className }: any) => (
    <a data-testid="mock-router-link" href={to} className={className}>
      {children}
    </a>
  ),
}));

describe('Button component', () => {
  it('renders a normal button by default', () => {
    const { container } = render(<Button>Click me</Button>);

    const btn = screen.getByTestId('sh-ui-button');
    expect(btn).toBeInTheDocument();
    expect(btn.tagName).toBe('BUTTON');
    expect(btn).toHaveTextContent('Click me');
    expect(container).toMatchSnapshot();
  });

  it('renders as type submit when form prop is provided', () => {
    render(<Button form="testForm">Click me</Button>);

    const btn = screen.getByTestId('sh-ui-button');
    expect(btn).toBeInTheDocument();
    expect(btn).toHaveAttribute('type', 'submit');
    expect(btn).toHaveAttribute('form', 'testForm');
  });

  it('says whether the content it shows and hides is shown', () => {
    const { rerender } = render(<Button ariaExpanded={false}>Review</Button>);
    expect(screen.getByTestId('sh-ui-button')).toHaveAttribute('aria-expanded', 'false');

    rerender(<Button ariaExpanded>Review</Button>);
    expect(screen.getByTestId('sh-ui-button')).toHaveAttribute('aria-expanded', 'true');

    rerender(<Button>Review</Button>);
    expect(screen.getByTestId('sh-ui-button')).not.toHaveAttribute('aria-expanded');
  });

  it('calls onClick when button is clicked', () => {
    const handleClick = jest.fn();
    render(<Button onClick={handleClick}>Press</Button>);

    const btn = screen.getByTestId('sh-ui-button');
    fireEvent.click(btn);

    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it('does NOT call onClick when disabled', () => {
    const handleClick = jest.fn();
    render(
      <Button isDisabled onClick={handleClick}>
        Disabled
      </Button>,
    );

    const btn = screen.getByTestId('sh-ui-button');
    fireEvent.click(btn);

    expect(handleClick).not.toHaveBeenCalled();
  });

  it('renders as an internal Link when "to" is provided', () => {
    const { container } = render(<Button to="/dashboard">Go</Button>);

    const link = screen.getByTestId('mock-router-link');
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute('href', '/dashboard');
    expect(link.tagName).toBe('A');
    expect(container).toMatchSnapshot();
  });

  it('renders as external link when "href" is provided', () => {
    const { container } = render(<Button href="https://example.com">External</Button>);

    const link = screen.getByTestId('sh-ui-button-link');
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute('href', 'https://example.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.tagName).toBe('A');
    expect(container).toMatchSnapshot();
  });

  it('applies danger class when isDanger=true', () => {
    render(<Button isDanger>Danger</Button>);

    const btn = screen.getByTestId('sh-ui-button');
    expect(btn.className).toMatch(/Danger/);
  });

  it('applies icon-only class when isIconOnly=true', () => {
    render(<Button isIconOnly>Icon</Button>);

    const btn = screen.getByTestId('sh-ui-button');
    expect(btn.className).toMatch(/IconOnly/);
  });

  it('supports custom className', () => {
    render(<Button className="custom-class">Hello</Button>);

    const btn = screen.getByTestId('sh-ui-button');
    expect(btn).toHaveClass('custom-class');
  });
  it('renders the data-analytics attributes a GTM click trigger reads', () => {
    render(
      <Button dataAnalytics="click_on_download_button" dataAnalyticsValue="map">
        Download
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Download' });
    expect(button).toHaveAttribute('data-analytics', 'click_on_download_button');
    expect(button).toHaveAttribute('data-analytics-value', 'map');
  });

  it('renders no data-analytics attribute without one', () => {
    render(<Button>Plain</Button>);
    expect(screen.getByRole('button', { name: 'Plain' })).not.toHaveAttribute('data-analytics');
  });

  it('opens an href in a new tab, or in this one with isSameTab', () => {
    const { rerender } = render(<Button href="https://example.com">Open</Button>);
    expect(screen.getByTestId('sh-ui-button-link')).toHaveAttribute('target', '_blank');

    rerender(
      <Button href="https://example.com" isSameTab>
        Open
      </Button>,
    );
    expect(screen.getByTestId('sh-ui-button-link')).not.toHaveAttribute('target');
  });
});
