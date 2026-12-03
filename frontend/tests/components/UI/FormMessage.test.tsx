import { render, screen } from '@testing-library/react';
import { FormMessage } from 'components/UI/FormMessage/FormMessage';

describe('FormMessage component', () => {
  it('renders message text', () => {
    const { container } = render(<FormMessage message="Hello world" />);

    expect(screen.getByText('Hello world')).toBeInTheDocument();
    expect(container).toMatchSnapshot();
  });

  it('renders info message by default', () => {
    const { container } = render(<FormMessage message="Info message" />);

    expect(screen.getByTestId('sh-form-message')).toHaveClass('InfoMessage');
    expect(screen.getByTestId('sh-form-message-icon-info')).toBeInTheDocument();
    expect(container).toMatchSnapshot();
  });

  it('renders error type', () => {
    const { container } = render(<FormMessage message="Error!" type="error" />);

    expect(screen.getByTestId('sh-form-message')).toHaveClass('ErrorMessage');
    expect(screen.getByTestId('sh-form-message-icon-error')).toBeInTheDocument();
    expect(container).toMatchSnapshot();
  });

  it('renders warning type', () => {
    const { container } = render(<FormMessage message="Warn" type="warning" />);

    expect(screen.getByTestId('sh-form-message')).toHaveClass('WarningMessage');
    expect(screen.getByTestId('sh-form-message-icon-warning')).toBeInTheDocument();
    expect(container).toMatchSnapshot();
  });

  it('renders success type', () => {
    render(<FormMessage message="Saved" type="success" />);

    expect(screen.getByTestId('sh-form-message')).toHaveClass('SuccessMessage');
    expect(screen.getByTestId('sh-form-message-icon-success')).toBeInTheDocument();
  });

  it('renders pending type', () => {
    render(<FormMessage message="Saving…" type="pending" />);

    expect(screen.getByTestId('sh-form-message')).toHaveClass('PendingMessage');
    expect(screen.getByTestId('sh-form-message-icon-pending')).toBeInTheDocument();
  });

  it('applies withBackground and Border classes', () => {
    const { container } = render(<FormMessage message="With background" withBackground />);

    expect(screen.getByTestId('sh-form-message')).toHaveClass('Global');
    expect(screen.getByTestId('sh-form-message')).toHaveClass('Border');
    expect(container).toMatchSnapshot();
  });

  it('accepts additional className', () => {
    render(<FormMessage message="Message" className="test-class" />);

    expect(screen.getByTestId('sh-form-message')).toHaveClass('test-class');
  });

  it('does not apply Border class with showBorder false', () => {
    render(<FormMessage message="Message" withBackground showBorder={false} />);

    expect(screen.getByTestId('sh-form-message')).not.toHaveClass('Border');
  });
});
