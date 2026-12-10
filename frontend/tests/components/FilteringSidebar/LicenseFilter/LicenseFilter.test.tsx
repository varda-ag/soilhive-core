import { render, screen, fireEvent } from '@testing-library/react';
import { LicenseFilter } from 'components/FilteringSidebar/LicenseFilter/LicenseFilter';
import { useLicenseFilters } from 'hooks/useLicenseFilters';
import { __setIsMobileLayout } from 'hooks/useDevice';

jest.mock('hooks/useLicenseFilters', () => ({
  useLicenseFilters: jest.fn(),
}));

jest.mock('hooks/useDevice');

jest.mock('components/UI', () => ({
  Accordion: ({ title, children, pillsSlot }: any) => (
    <div data-testid="mock-accordion">
      <span data-testid="accordion-title">{title}</span>
      {pillsSlot}
      {children}
    </div>
  ),
  SelectionPills: ({ selections, onRemove }: any) => (
    <div data-testid="mock-selection-pills">
      {selections.map((s: any) => (
        <button key={s.id} data-testid={`pill-${s.id}`} onClick={() => onRemove(s.id)}>
          {s.label}
        </button>
      ))}
    </div>
  ),
  FormMessage: ({ message }: any) => <div data-testid="mock-form-message">{message}</div>,
}));

jest.mock('components/UI/Checkbox/Checkbox', () => ({
  Checkbox: ({ label, value, size, onChange }: any) => (
    <input type="checkbox" aria-label={label} data-size={size} checked={value} onChange={e => onChange(e.target.checked)} />
  ),
}));

const useLicenseFiltersMock = useLicenseFilters as jest.MockedFunction<typeof useLicenseFilters>;

const OPTIONS = [
  {
    id: 'cc-by-4-0',
    name: 'CC BY 4.0',
    label: 'CC BY 4.0 Attribution 4.0 International',
    url: 'https://creativecommons.org/licenses/by/4.0/',
  },
  { id: 'own-terms', name: 'Own terms', label: 'Own terms', url: undefined },
];

function mockHook(overrides = {}) {
  const value = {
    isLoading: false,
    hasNoOptions: false,
    availableOptions: OPTIONS,
    selectedIds: [] as string[],
    pillSelections: [],
    hasUnavailableLicenseSelected: false,
    handleOnChange: jest.fn(),
    handlePillRemove: jest.fn(),
    ...overrides,
  };
  useLicenseFiltersMock.mockReturnValue(value);
  return value;
}

describe('LicenseFilter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __setIsMobileLayout(false);
  });

  it('is titled Data license and lists each license with a box', () => {
    mockHook();

    render(<LicenseFilter />);

    expect(screen.getByTestId('accordion-title')).toHaveTextContent('Data license');
    expect(screen.getByPlaceholderText('Search license')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'CC BY 4.0 Attribution 4.0 International' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Own terms' })).toBeInTheDocument();
  });

  it('links a license to its text in a new tab, and gives none without a url', () => {
    mockHook();

    render(<LicenseFilter />);

    const link = screen.getByTestId('sh-license-link-cc-by-4-0');
    expect(link).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByTestId('sh-license-link-own-terms')).not.toBeInTheDocument();
  });

  it('adds a ticked license to those picked', () => {
    const { handleOnChange } = mockHook({ selectedIds: ['own-terms'] });

    render(<LicenseFilter />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'CC BY 4.0 Attribution 4.0 International' }));

    expect(handleOnChange).toHaveBeenCalledWith(['own-terms', 'cc-by-4-0']);
  });

  it('drops an unticked license', () => {
    const { handleOnChange } = mockHook({ selectedIds: ['own-terms', 'cc-by-4-0'] });

    render(<LicenseFilter />);
    const box = screen.getByRole('checkbox', { name: 'CC BY 4.0 Attribution 4.0 International' });
    expect(box).toBeChecked();
    fireEvent.click(box);

    expect(handleOnChange).toHaveBeenCalledWith(['own-terms']);
  });

  it('narrows the list to the licenses matching the search, whatever the case', () => {
    mockHook();

    render(<LicenseFilter />);
    fireEvent.change(screen.getByPlaceholderText('Search license'), { target: { value: 'attribution' } });

    expect(screen.getByRole('checkbox', { name: 'CC BY 4.0 Attribution 4.0 International' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Own terms' })).not.toBeInTheDocument();
  });

  it('shows the pills and removes one', () => {
    const { handlePillRemove } = mockHook({
      selectedIds: ['cc-by-4-0'],
      pillSelections: [{ id: 'cc-by-4-0', label: 'CC BY 4.0 Attribution 4.0 International' }],
    });

    render(<LicenseFilter />);
    fireEvent.click(screen.getByTestId('pill-cc-by-4-0'));

    expect(handlePillRemove).toHaveBeenCalledWith('cc-by-4-0');
  });

  it('shows a skeleton while loading', () => {
    mockHook({ isLoading: true });

    render(<LicenseFilter />);

    expect(screen.getByTestId('skeleton-container-data-license')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Search license')).not.toBeInTheDocument();
  });

  it('says no filter is available when the area has no license', () => {
    mockHook({ hasNoOptions: true, availableOptions: [] });

    render(<LicenseFilter />);

    expect(screen.getByTestId('mock-form-message')).toHaveTextContent('No filter is available');
    expect(screen.queryByPlaceholderText('Search license')).not.toBeInTheDocument();
  });

  it('uses medium boxes on mobile', () => {
    __setIsMobileLayout(true);
    mockHook();

    render(<LicenseFilter />);

    expect(screen.getByRole('checkbox', { name: 'Own terms' })).toHaveAttribute('data-size', 'medium');
  });
});
