import { render, screen, fireEvent } from '@testing-library/react';
import { SoilDataFileRow } from '../../src/pages/AdminPortal/DatasetsSoilDataStep/SoilDataFileRow/SoilDataFileRow';

jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('components/UI', () => ({
  Button: ({ children, onClick, dataTestId, ariaLabel }: any) => (
    <button onClick={onClick} data-testid={dataTestId ?? 'sh-ui-button'} aria-label={ariaLabel}>
      {children}
    </button>
  ),
  FormMessage: ({ message }: any) => <div data-testid="sh-form-message">{message}</div>,
}));

jest.mock('components/Dialog/Dialog', () => ({
  Dialog: ({ visible, header, children, onPrimary }: any) =>
    visible ? (
      <div data-testid="sh-dialog">
        <div data-testid="sh-dialog-header">{header}</div>
        <div>{children}</div>
        <button onClick={onPrimary} data-testid="sh-dialog-close">
          Close
        </button>
      </div>
    ) : null,
}));

jest.mock('../../src/pages/AdminPortal/DatasetsSoilDataStep/MapPreviewDialog/MapPreviewDialog', () => ({
  MapPreviewDialog: ({ visible, fileName, onClose }: any) =>
    visible ? (
      <div data-testid="sh-map-preview-dialog">
        {fileName}
        <button onClick={onClose} data-testid="sh-map-preview-close" />
      </div>
    ) : null,
}));

jest.mock('assets/icons/question-round-icon.svg?react', () => {
  const Mock = () => <div data-testid="sh-question-icon" />;
  Mock.displayName = 'Mock';
  return Mock;
});

const mockFile = {
  id: 'file-123',
  name: 'test-soil-data.csv',
  file: { size: 1048576 } as File, // 1.0 Mb
  crs: 'EPSG:4326',
  inferredCrs: undefined,
  progress: 100,
};

const mockCrsOptions = [
  { code: 4326, name: 'WGS 84' },
  { code: 3857, name: 'WGS 84 / Pseudo-Mercator' },
  { code: 25832, name: 'ETRS89 / UTM zone 32N' },
];

describe('SoilDataFileRow', () => {
  const onCrsChange = jest.fn();
  const onCrsSelect = jest.fn();
  const onRemove = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows the own size of a file from a ZIP, not that of the ZIP', () => {
    render(
      <SoilDataFileRow
        soilDataFile={{ ...mockFile, sizeBytes: 2048 }}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.getByText('2.0 Kb')).toBeInTheDocument();
    expect(screen.queryByText('1.0 Mb')).not.toBeInTheDocument();
  });

  it('renders file name and formatted file size correctly', () => {
    render(
      <SoilDataFileRow
        soilDataFile={mockFile}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.getByText('test-soil-data.csv')).toBeInTheDocument();
    expect(screen.getByText('1.0 Mb')).toBeInTheDocument();
  });

  it('disables the CRS input when an inferredCrs exists (read-only mode)', () => {
    const readOnlyFile = { ...mockFile, inferredCrs: 'EPSG:4326' };

    render(
      <SoilDataFileRow
        soilDataFile={readOnlyFile}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    const input = screen.getByRole('combobox');
    expect(input).toBeDisabled();
  });

  it('renders the read-only CRS label when an inferredCrs exists', () => {
    const readOnlyFile = { ...mockFile, inferredCrs: 'EPSG:4326' };

    render(
      <SoilDataFileRow
        soilDataFile={readOnlyFile}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.getByLabelText('datasets.soil_data.crs_label_readonly')).toBe(screen.getByRole('combobox'));
    expect(screen.queryByText('datasets.soil_data.crs_label')).not.toBeInTheDocument();
  });

  it('renders the editable CRS label when no inferredCrs exists', () => {
    render(
      <SoilDataFileRow
        soilDataFile={mockFile}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.getByLabelText('datasets.soil_data.crs_label')).toBe(screen.getByRole('combobox'));
    expect(screen.queryByText('datasets.soil_data.crs_label_readonly')).not.toBeInTheDocument();
  });

  it('calls onCrsChange when the user types in the autocomplete', () => {
    render(
      <SoilDataFileRow
        soilDataFile={mockFile}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'EPSG:3857' } });

    expect(onCrsChange).toHaveBeenCalledWith('file-123', 'EPSG:3857');
  });

  it('renders a previously selected "EPSG:<code> - <name>" value in the input', () => {
    const fileWithNamedCrs = { ...mockFile, crs: 'EPSG:3857 - WGS 84 / Pseudo-Mercator' };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithNamedCrs}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.getByRole('combobox')).toHaveValue('EPSG:3857 - WGS 84 / Pseudo-Mercator');
  });

  it('does not reset a valid "EPSG:<code> - <name>" crs value on blur', () => {
    const fileWithNamedCrs = { ...mockFile, crs: 'EPSG:3857 - WGS 84 / Pseudo-Mercator', inferredCrs: undefined };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithNamedCrs}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    fireEvent.blur(screen.getByRole('combobox'));

    expect(onCrsChange).not.toHaveBeenCalled();
  });

  it('does not open the CRS list when a closing dialog gives the focus back', () => {
    render(
      <>
        <SoilDataFileRow
          soilDataFile={mockFile}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />
        <div role="dialog">
          <button data-testid="in-dialog" />
        </div>
      </>,
    );
    const input = screen.getByRole('combobox');
    const panel = () => document.querySelector('.p-autocomplete-panel');

    fireEvent.blur(input, { relatedTarget: screen.getByTestId('in-dialog') });
    fireEvent.focus(input);
    expect(panel()).not.toBeInTheDocument();

    fireEvent.blur(input);
    fireEvent.focus(input);
    expect(panel()).toBeInTheDocument();
  });

  it('stays empty once erased, though the backend still holds a CRS', () => {
    render(
      <SoilDataFileRow
        soilDataFile={{ ...mockFile, crs: '', suppliedCrs: 'EPSG:4326' }}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    const input = screen.getByRole('combobox');
    expect(input).toHaveValue('');
    fireEvent.blur(input);
    expect(onCrsChange).not.toHaveBeenCalled();
  });

  it('clears a half-typed crs on blur, leaving the detected one to show through', () => {
    const fileWithInferred = { ...mockFile, crs: 'INVALID', inferredCrs: 'EPSG:4326' };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithInferred}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    const input = screen.getByRole('combobox');
    fireEvent.blur(input);

    // Cleared rather than overwritten with the detected value: `crs` records a user choice, and
    // the field falls back to the detected CRS on its own.
    expect(onCrsChange).toHaveBeenCalledWith('file-123', null);
  });

  describe('detected CRS', () => {
    // The three states the upload step can be in, as the file metadata reports them.
    const rasterWithEpsg = { ...mockFile, name: 'a.tif', crs: null, isRaster: true, inferredCrs: 'EPSG:3857', hasCustomCrs: false };
    const rasterWithCustomCrs = { ...mockFile, name: 'a.tif', crs: null, isRaster: true, inferredCrs: undefined, hasCustomCrs: true };
    const rasterWithNoCrs = { ...mockFile, name: 'a.tif', crs: null, isRaster: true, inferredCrs: undefined, hasCustomCrs: false };

    it('pre-selects the detected EPSG as its full list entry and locks the field', () => {
      render(
        <SoilDataFileRow
          soilDataFile={rasterWithEpsg}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      // The bare code is what detection yields; the row shows the entry it belongs to so the
      // field reads as a selection. Locked because the file already declares it — correcting a
      // wrong one means correcting the file.
      expect(screen.getByRole('combobox')).toHaveValue('EPSG:3857 - WGS 84 / Pseudo-Mercator');
      expect(screen.getByRole('combobox')).toBeDisabled();
    });

    it('falls back to the bare code when the detected EPSG is not in the list', () => {
      const unlisted = { ...rasterWithEpsg, inferredCrs: 'EPSG:99999' };

      render(
        <SoilDataFileRow
          soilDataFile={unlisted}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.getByRole('combobox')).toHaveValue('EPSG:99999');
    });

    it('shows the custom-CRS message and disables the field for a raster with no EPSG code', () => {
      render(
        <SoilDataFileRow
          soilDataFile={rasterWithCustomCrs}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.getByRole('combobox')).toHaveValue('datasets.soil_data.crs_custom_detected');
      expect(screen.getByRole('combobox')).toBeDisabled();
    });

    it('leaves the field empty and editable for a raster that declares no CRS', () => {
      render(
        <SoilDataFileRow
          soilDataFile={rasterWithNoCrs}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.getByRole('combobox')).toHaveValue('');
      expect(screen.getByRole('combobox')).not.toBeDisabled();
      expect(screen.getByLabelText('datasets.soil_data.crs_label')).toBe(screen.getByRole('combobox'));
    });

    // Vector staging passes the EPSG code to ogr2ogr and assumes WGS 84 without one, so a custom
    // CRS is not enough there and the field must stay open for the user to supply a code.
    it('does not lock the field for a vector file on a custom CRS', () => {
      const vectorWithCustomCrs = { ...mockFile, crs: null, isRaster: false, inferredCrs: undefined, hasCustomCrs: true };

      render(
        <SoilDataFileRow
          soilDataFile={vectorWithCustomCrs}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.getByRole('combobox')).not.toBeDisabled();
      expect(screen.getByRole('combobox')).toHaveValue('');
    });
  });

  // Chosen earlier and saved: shown as its list entry, but still the user's to change
  it('shows a supplied CRS as its full list entry and keeps the field editable', () => {
    const fileWithSuppliedCrs = { ...mockFile, crs: null, suppliedCrs: 'EPSG:25832' };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithSuppliedCrs}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.getByRole('combobox')).toHaveValue('EPSG:25832 - ETRS89 / UTM zone 32N');
    expect(screen.getByRole('combobox')).not.toBeDisabled();
  });

  it.each([
    ['locks the CRS of a loaded file', { crs: null, suppliedCrs: 'EPSG:25832' }, true],
    ['lets a loaded file without a CRS be given one', { crs: null, suppliedCrs: undefined }, false],
    ['keeps the field editable until the one it is given is saved', { crs: 'EPSG:4326 - WGS 84', suppliedCrs: undefined }, false],
    ['locks the field once it is saved', { crs: 'EPSG:4326 - WGS 84', suppliedCrs: 'EPSG:4326' }, true],
  ])('%s', (_, crsFields, isDisabled) => {
    render(
      <SoilDataFileRow
        soilDataFile={{ ...mockFile, ...crsFields, isLoaded: true }}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect((screen.getByRole('combobox') as HTMLInputElement).disabled).toBe(isDisabled);
  });

  describe('map preview', () => {
    const corners: [[number, number], [number, number], [number, number], [number, number]] = [
      [9, 46],
      [10, 46],
      [10, 45],
      [9, 45],
    ];

    it('shows no map preview button for a file that cannot be placed on a map', () => {
      render(
        <SoilDataFileRow
          soilDataFile={mockFile}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.queryByTestId('sh-map-preview-button')).not.toBeInTheDocument();
    });

    it('opens the map preview from its button and closes it again', () => {
      render(
        <SoilDataFileRow
          soilDataFile={{ ...mockFile, georeferenceWgs84: corners }}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.getByLabelText('datasets.soil_data.map_preview.button')).toBe(screen.getByTestId('sh-map-preview-button'));
      fireEvent.click(screen.getByTestId('sh-map-preview-button'));
      expect(screen.getByTestId('sh-map-preview-dialog')).toHaveTextContent('test-soil-data.csv');

      fireEvent.click(screen.getByTestId('sh-map-preview-close'));
      expect(screen.queryByTestId('sh-map-preview-dialog')).not.toBeInTheDocument();
    });
  });

  describe('NODATA', () => {
    it('shows it after the file size for a raster', () => {
      const raster = { ...mockFile, name: 'a.tif', isRaster: true, rasterBands: [{ band_number: 1, data_type: 'Byte', no_data_value: 0 }] };

      render(
        <SoilDataFileRow
          soilDataFile={raster}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.getByText('1.0 Mb')).toContainElement(screen.getByText('datasets.soil_data.nodata'));
    });

    it('is not shown for a vector file', () => {
      render(
        <SoilDataFileRow
          soilDataFile={mockFile}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.queryByText('datasets.soil_data.nodata')).not.toBeInTheDocument();
    });
  });

  describe('raster with no georeferencing', () => {
    const ungeoreferenced = {
      ...mockFile,
      name: 'a.tif',
      crs: null,
      isRaster: true,
      isUngeoreferencedRaster: true,
      error: 'datasets.soil_data.no_georeference_error',
    };

    it('shows the error and locks the CRS field', () => {
      render(
        <SoilDataFileRow
          soilDataFile={ungeoreferenced}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.getByTestId('sh-form-message')).toHaveTextContent('datasets.soil_data.no_georeference_error');
      expect(screen.getByRole('combobox')).toBeDisabled();
    });

    it('offers no field comparison, which only explains a structure mismatch', () => {
      render(
        <SoilDataFileRow
          soilDataFile={ungeoreferenced}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      expect(screen.queryByTestId('sh-diff-button')).not.toBeInTheDocument();
    });
  });

  it('calls onRemove when the cross button is clicked', () => {
    render(
      <SoilDataFileRow
        soilDataFile={mockFile}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    const removeBtn = screen.getByTestId('sh-soil-data-remove-file');
    fireEvent.click(removeBtn);

    expect(onRemove).toHaveBeenCalledWith('file-123');
  });

  it('renders FormMessage when soilDataFile.error is set', () => {
    const fileWithError = { ...mockFile, error: 'This file has an incompatible structure with the first uploaded file.' };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithError}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.getByTestId('sh-form-message')).toBeInTheDocument();
    expect(screen.getByText(/incompatible structure/)).toBeInTheDocument();
  });

  it('does not render FormMessage when soilDataFile.error is null', () => {
    const fileWithoutError = { ...mockFile, error: null };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithoutError}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.queryByTestId('sh-form-message')).not.toBeInTheDocument();
  });

  it('renders the diff button when error is set', () => {
    const fileWithError = { ...mockFile, error: 'Inconsistent', missingFields: ['lat'], extraFields: [] };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithError}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.getByTestId('sh-diff-button')).toBeInTheDocument();
  });

  it('does not render the diff button when error is null', () => {
    render(
      <SoilDataFileRow
        soilDataFile={mockFile}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );

    expect(screen.queryByTestId('sh-diff-button')).not.toBeInTheDocument();
  });

  it('opens the diff dialog when the diff button is clicked', () => {
    const fileWithError = { ...mockFile, error: 'Inconsistent', missingFields: ['latitude'], extraFields: ['lat'] };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithError}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );
    fireEvent.click(screen.getByTestId('sh-diff-button'));

    expect(screen.getByTestId('sh-dialog')).toBeInTheDocument();
  });

  it('shows missing fields in the dialog', () => {
    const fileWithError = { ...mockFile, error: 'Inconsistent', missingFields: ['latitude', 'longitude'], extraFields: [] };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithError}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );
    fireEvent.click(screen.getByTestId('sh-diff-button'));

    expect(screen.getByText('latitude')).toBeInTheDocument();
    expect(screen.getByText('longitude')).toBeInTheDocument();
  });

  it('shows extra fields in the dialog', () => {
    const fileWithError = { ...mockFile, error: 'Inconsistent', missingFields: [], extraFields: ['lat', 'lon'] };

    render(
      <SoilDataFileRow
        soilDataFile={fileWithError}
        onCrsChange={onCrsChange}
        onCrsSelect={onCrsSelect}
        onRemove={onRemove}
        crsOptions={mockCrsOptions}
      />,
    );
    fireEvent.click(screen.getByTestId('sh-diff-button'));

    expect(screen.getByText('lat')).toBeInTheDocument();
    expect(screen.getByText('lon')).toBeInTheDocument();
  });

  describe('CRS panel width', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('does not apply an explicit panel width when a 2D canvas context is unavailable (e.g. in jsdom)', () => {
      render(
        <SoilDataFileRow
          soilDataFile={mockFile}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );

      fireEvent.focus(screen.getByRole('combobox'));

      const panel = document.querySelector('.p-autocomplete-panel') as HTMLElement;
      expect(panel).toBeInTheDocument();
      expect(panel.style.width).toBe('');
    });

    it('sizes the panel to the longest "EPSG:<code> - <name>" option, measuring only that one', () => {
      const measureText = jest.fn((text: string) => ({ width: text.length * 10 }) as TextMetrics);
      jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText, font: '' } as any);

      render(
        <SoilDataFileRow
          soilDataFile={mockFile}
          onCrsChange={onCrsChange}
          onCrsSelect={onCrsSelect}
          onRemove={onRemove}
          crsOptions={mockCrsOptions}
        />,
      );
      fireEvent.focus(screen.getByRole('combobox'));

      const longestOption = 'EPSG:3857 - WGS 84 / Pseudo-Mercator';
      expect(measureText).toHaveBeenCalledTimes(1);
      expect(measureText).toHaveBeenCalledWith(longestOption);

      const panel = document.querySelector('.p-autocomplete-panel') as HTMLElement;
      expect(panel.style.width).toBe(`${longestOption.length * 10 + 32}px`);
    });
  });
});
