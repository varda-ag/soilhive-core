import { fireEvent, render, screen } from '@testing-library/react';
import { DatasetsSoilDataStep } from '../../../src/pages/AdminPortal/DatasetsSoilDataStep/DatasetsSoilDataStep';
import { useDatasetsSoilData } from 'hooks/useDatasetsSoilData';
import { useStorageConfig } from 'hooks/useStorageConfig';

jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key),
  }),
  Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
}));

jest.mock('hooks/useDatasetsSoilData', () => ({
  useDatasetsSoilData: jest.fn(),
  ALLOWED_EXTENSIONS: [],
  isRemovable: () => true,
}));

jest.mock('hooks/useStorageConfig', () => ({
  useStorageConfig: jest.fn(),
}));

// Keeps the map library out of this test
jest.mock('../../../src/pages/AdminPortal/DatasetsSoilDataStep/MapPreviewDialog/MapPreviewDialog', () => ({
  MapPreviewDialog: () => null,
}));

function buildHookMock(overrides: Record<string, unknown> = {}) {
  (useDatasetsSoilData as jest.Mock).mockReturnValue({
    fileInputRef: { current: null },
    soilDataFiles: [],
    uploadingFiles: [],
    uploadWarnings: [],
    isPreviousEnabled: true,
    isContinueEnabled: false,
    isSaving: false,
    handleFiles: jest.fn(),
    handleCrsChange: jest.fn(),
    removeFile: jest.fn(),
    clearAll: jest.fn(),
    handlePrevious: jest.fn(),
    handleSaveAndContinueLater: jest.fn(),
    handleContinue: jest.fn(),
    ...overrides,
  });
}

describe('DatasetsSoilDataStep', () => {
  beforeEach(() => {
    buildHookMock();
    (useStorageConfig as jest.Mock).mockReturnValue({
      storageConfig: { storageMode: 'local', maxUploadSizeMB: 500 },
      isLoading: false,
      isError: false,
    });
  });

  it('renders matches snapshot', () => {
    const { container } = render(<DatasetsSoilDataStep />);
    expect(container).toMatchSnapshot();
  });

  it('disables Previous, Continue and Save-and-continue-later while a save is in flight, even if otherwise enabled', () => {
    buildHookMock({ isContinueEnabled: true, isSaving: true });
    render(<DatasetsSoilDataStep />);

    expect(screen.getByText('datasets.actions.previous').closest('button')).toBeDisabled();
    expect(screen.getByText('datasets.actions.continue').closest('button')).toBeDisabled();
    expect(screen.getByText('datasets.actions.save_and_continue_later').closest('button')).toBeDisabled();
  });

  it('enables Previous, Continue and Save-and-continue-later once isContinueEnabled is true and no save is in flight', () => {
    buildHookMock({ isContinueEnabled: true, isSaving: false });
    render(<DatasetsSoilDataStep />);

    expect(screen.getByText('datasets.actions.previous').closest('button')).toBeEnabled();
    expect(screen.getByText('datasets.actions.continue').closest('button')).toBeEnabled();
    expect(screen.getByText('datasets.actions.save_and_continue_later').closest('button')).toBeEnabled();
  });

  it.each([true, false])('takes no upload or CRS choice while the saved files are being loaded: %s', isFetchingFiles => {
    buildHookMock({ isFetchingFiles, crsOptions: [], soilDataFiles: [{ id: '1', name: 'a.csv', file: null, progress: 100, crs: null }] });
    render(<DatasetsSoilDataStep />);

    expect((screen.getByTestId('upload-input') as HTMLInputElement).disabled).toBe(isFetchingFiles);
    expect((screen.getByRole('combobox') as HTMLInputElement).disabled).toBe(isFetchingFiles);
  });

  it('disables Previous when the step cannot be saved', () => {
    buildHookMock({ isPreviousEnabled: false });
    render(<DatasetsSoilDataStep />);

    expect(screen.getByText('datasets.actions.previous').closest('button')).toBeDisabled();
  });

  it('asks whether to apply the selected CRS to the other files', () => {
    const confirmCrsSharing = jest.fn();
    const cancelCrsSharing = jest.fn();
    buildHookMock({
      removalToConfirm: null,
      crsSharing: { crs: 'EPSG:4326 - WGS 84', fileIds: ['2', '3'], status: 'asking' },
      confirmCrsSharing,
      cancelCrsSharing,
    });
    render(<DatasetsSoilDataStep />);

    expect(screen.getByText('datasets.soil_data.share_crs_modal.message {"count":2,"crs":"EPSG:4326 - WGS 84"}')).toBeInTheDocument();
    fireEvent.click(screen.getByText('datasets.soil_data.share_crs_modal.confirm'));
    expect(confirmCrsSharing).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('datasets.soil_data.share_crs_modal.cancel'));
    expect(cancelCrsSharing).toHaveBeenCalledTimes(1);
  });

  it('shows which files of a ZIP were left out, as a warning', () => {
    buildHookMock({ uploadWarnings: ['db.zip: 1 file was left out: silt.sdat'] });
    render(<DatasetsSoilDataStep />);

    expect(screen.getByText('db.zip: 1 file was left out: silt.sdat')).toBeInTheDocument();
    expect(screen.getByTestId('sh-form-message-icon-warning')).toBeInTheDocument();
  });

  it('appends the max upload size to the caption', () => {
    render(<DatasetsSoilDataStep />);

    expect(screen.getByText('datasets.soil_data.upload_caption datasets.soil_data.max_size_caption {"size":"500 MB"}')).toBeInTheDocument();
  });
});
