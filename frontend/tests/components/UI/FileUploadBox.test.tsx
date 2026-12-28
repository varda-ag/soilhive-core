import { createRef, type RefObject } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { FileUploadBox } from 'components/UI/FileUploadBox/FileUploadBox';

const UseDropAreaMock = jest.fn();

jest.mock('react-use/lib/useDropArea', () => ({
  __esModule: true,
  default: (...args: unknown[]) => UseDropAreaMock(...args),
}));

jest.mock('components/UI/ProgressBar/ProgressBar', () => ({
  ProgressBar: ({ progress, indeterminate }: { progress: number[]; indeterminate?: boolean }) => (
    <div data-testid="progress-bar" data-indeterminate={String(!!indeterminate)}>
      {progress.join(',')}
    </div>
  ),
}));

jest.mock('components/UI/FormMessage/FormMessage', () => ({
  FormMessage: ({ message, type }: { message: string; type: string }) => (
    <div data-testid="form-message">
      {type}:{message}
    </div>
  ),
}));

describe('FileUploadBox', () => {
  const mockHandleFiles = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();

    UseDropAreaMock.mockReturnValue([{}]);
  });

  it('renders empty state and matches snapshot', () => {
    const { container } = render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" />);

    expect(screen.getByTestId('sh-ui-fileuploadbox')).toBeInTheDocument();
    expect(screen.getByTestId('sh-ui-fileuploadbox-droparea')).toBeInTheDocument();
    expect(screen.getByTestId('svg-icon-mock')).toBeInTheDocument();

    expect(screen.getByText('Drag and drop a file here or')).toBeInTheDocument();
    expect(screen.getByText('Upload your file')).toBeInTheDocument();

    expect(container).toMatchSnapshot();
  });

  it.each([
    [true, 0],
    [false, 1],
  ])('takes dropped files unless it is disabled: %s', (disabled, calls) => {
    render(<FileUploadBox handleFiles={mockHandleFiles} disabled={disabled} />);

    UseDropAreaMock.mock.calls[0][0].onFiles([new File(['a'], 'first.csv')]);

    expect(mockHandleFiles).toHaveBeenCalledTimes(calls);
  });

  it('renders uploading state for files', () => {
    const files = [new File(['a'], 'first.csv', { type: 'text/csv' }), new File(['b'], 'second.csv', { type: 'text/csv' })];

    render(
      <FileUploadBox
        handleFiles={mockHandleFiles}
        caption="Upload your file"
        files={files}
        uploadProgress={{ 'first.csv': [10, 20], 'second.csv': [50] }}
      />,
    );

    expect(screen.getByText('Uploading: first.csv')).toBeInTheDocument();
    expect(screen.getByText('Uploading: second.csv')).toBeInTheDocument();

    const progressBars = screen.getAllByTestId('progress-bar');
    expect(progressBars).toHaveLength(2);
    expect(progressBars[0]).toHaveTextContent('10,20');
    expect(progressBars[1]).toHaveTextContent('50');
  });

  it('shows processing once every part of a file is sent', () => {
    const files = [new File(['a'], 'first.csv', { type: 'text/csv' }), new File(['b'], 'second.csv', { type: 'text/csv' })];

    render(<FileUploadBox handleFiles={mockHandleFiles} files={files} uploadProgress={{ 'first.csv': [100], 'second.csv': [100, 50] }} />);

    expect(screen.getByText('Processing: first.csv')).toBeInTheDocument();
    expect(screen.getByText('Uploading: second.csv')).toBeInTheDocument();
    const [first, second] = screen.getAllByTestId('progress-bar');
    expect(first).toHaveAttribute('data-indeterminate', 'true');
    expect(second).toHaveAttribute('data-indeterminate', 'false');
  });

  it('uses the given processing text', () => {
    const files = [new File(['a'], 'first.csv', { type: 'text/csv' })];

    render(<FileUploadBox handleFiles={mockHandleFiles} files={files} uploadProgress={{ 'first.csv': [100] }} processingText="Reading" />);

    expect(screen.getByText('Reading: first.csv')).toBeInTheDocument();
  });

  it('shows reading, with an indeterminate bar, before any progress', () => {
    const files = [new File(['a'], 'first.csv', { type: 'text/csv' })];

    render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" files={files} uploadProgress={{}} />);

    expect(screen.getByText('Reading: first.csv')).toBeInTheDocument();
    expect(screen.getByTestId('progress-bar')).toHaveAttribute('data-indeterminate', 'true');
  });

  it('shows uploading, with a normal bar, once progress starts at 0', () => {
    const files = [new File(['a'], 'first.csv', { type: 'text/csv' })];

    render(<FileUploadBox handleFiles={mockHandleFiles} files={files} uploadProgress={{ 'first.csv': [0] }} />);

    expect(screen.getByText('Uploading: first.csv')).toBeInTheDocument();
    expect(screen.getByTestId('progress-bar')).toHaveAttribute('data-indeterminate', 'false');
  });

  it('calls handleFiles on input change', () => {
    render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" />);

    const input = screen.getByTestId('upload-input') as HTMLInputElement;
    const file = new File(['test'], 'file.csv', { type: 'text/csv' });

    fireEvent.change(input, {
      target: {
        files: [file],
      },
    });

    expect(mockHandleFiles).toHaveBeenCalledTimes(1);
    expect(mockHandleFiles.mock.calls[0][0]).toEqual([file]);
  });

  it('disables file input when disabled=true', () => {
    render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" disabled />);

    expect(screen.getByTestId('upload-input')).toBeDisabled();
  });

  it('sets multiple=true by default', () => {
    render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" />);

    expect(screen.getByTestId('upload-input')).toHaveAttribute('multiple');
  });

  it('sets multiple=false for single file upload', () => {
    render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" isSingleFileUpload={true} />);

    expect(screen.getByTestId('upload-input')).not.toHaveAttribute('multiple');
  });

  it('renders error message', () => {
    render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" errorMessage="Upload failed" />);

    expect(screen.getByTestId('form-message')).toHaveTextContent('error:Upload failed');
  });

  it('does not render error message when errorMessage is empty', () => {
    render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" errorMessage={null} />);

    expect(screen.queryByTestId('form-message')).not.toBeInTheDocument();
  });

  it('passes fileInputRef to input', () => {
    const ref = createRef<HTMLInputElement>();
    render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" fileInputRef={ref as RefObject<HTMLInputElement>} />);

    expect(ref.current).toBe(screen.getByTestId('upload-input'));
  });

  it('initializes useDropArea with onFiles handler', () => {
    render(<FileUploadBox handleFiles={mockHandleFiles} caption="Upload your file" />);

    expect(UseDropAreaMock).toHaveBeenCalledTimes(1);

    const firstCallArg = UseDropAreaMock.mock.calls[0][0];
    expect(firstCallArg).toEqual(
      expect.objectContaining({
        onFiles: expect.any(Function),
      }),
    );

    const droppedFiles = [new File(['a'], 'dropped.csv', { type: 'text/csv' })];
    firstCallArg.onFiles(droppedFiles);

    expect(mockHandleFiles).toHaveBeenCalledWith(droppedFiles);
  });

  it('links each box on a page to its own file input', () => {
    const firstHandleFiles = jest.fn();
    const secondHandleFiles = jest.fn();
    render(
      <>
        <FileUploadBox handleFiles={firstHandleFiles} />
        <FileUploadBox handleFiles={secondHandleFiles} />
      </>,
    );

    const boxes = screen.getAllByTestId('sh-ui-fileuploadbox') as HTMLLabelElement[];
    const inputs = screen.getAllByTestId('upload-input');
    expect(boxes.map(box => box.control)).toEqual(inputs);

    const file = new File(['a'], 'second.csv', { type: 'text/csv' });
    fireEvent.change(boxes[1].control!, { target: { files: [file] } });
    expect(secondHandleFiles).toHaveBeenCalledWith([file]);
    expect(firstHandleFiles).not.toHaveBeenCalled();
  });
});
