import { MemoryRouter, Route, Routes } from 'react-router';
import { render, screen } from '@testing-library/react';
import { AdminPortalModule } from '../../src/modules/AdminPortalModule';
import { ADMIN_ROUTES, ADMIN_ROOT } from '../../src/configuration/admin';
import {
  ADMIN_PORTAL_DATA_MENU,
  ADMIN_PORTAL_LEGAL_MENU,
  ADMIN_PORTAL_UI_MENU,
  ADMIN_PORTAL_USERS_MENU,
  MAP_BASED_FILTERS,
  useEntitlements,
} from 'hooks/useEntitlementsHook';

jest.mock('components/PageTitle', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <div data-testid="page-title">{title}</div>,
}));

jest.mock('hooks/useEntitlementsHook', () => ({
  __esModule: true,
  ADMIN_PORTAL_DATA_MENU: 0,
  ADMIN_PORTAL_UI_MENU: 1,
  ADMIN_PORTAL_LEGAL_MENU: 2,
  ADMIN_PORTAL_USERS_MENU: 3,
  MAP_BASED_FILTERS: 4,
  useEntitlements: jest.fn(),
}));

jest.mock('../../src/pages/AdminPortal', () => ({
  TermsAndConditions: () => <div>TermsAndConditions page</div>,
  PrivacyPolicy: () => <div>PrivacyPolicy page</div>,
  NotificationBanner: () => <div>NotificationBanner page</div>,
  DatasetsPublication: () => <div>DatasetsPublication page</div>,
  LookAndFeel: () => <div>LookAndFeel page</div>,
  Plugins: () => <div>Plugins page</div>,
  MapBasedFilters: () => <div>MapBasedFilters page</div>,
  ExportSettings: () => <div>ExportSettings page</div>,
  MapSettings: () => <div>MapSettings page</div>,
}));

jest.mock('../../src/pages/AdminPortal/DatasetsGeneralInfoStep/DatasetsGeneralInfoStep', () => ({
  DatasetsGeneralInfoStep: () => <div>DatasetsGeneralInfoStep page</div>,
}));

jest.mock('../../src/pages/AdminPortal/DatasetsMappingsStep/DatasetsMappingsStep', () => ({
  DatasetsMappingsStep: () => <div>DatasetsMappingsStep page</div>,
}));

jest.mock('../../src/pages/AdminPortal/DatasetsSoilDataStep/DatasetsSoilDataStep', () => ({
  DatasetsSoilDataStep: () => <div>DatasetsSoilDataStep page</div>,
}));

jest.mock('hooks/useTheme', () => ({
  __esModule: true,
  default: jest.fn().mockReturnValue({
    themeConfig: { privacyPolicyHtml: '', termsAndConditionsHtml: '' },
  }),
}));

jest.mock('../../src/pages/AdminPortal/DatasetsEditRedirect', () => ({
  DatasetsEditRedirect: () => null,
}));

jest.mock('../../src/pages/AdminPortal/DatasetsPreviewStep/DatasetsPreviewStep', () => ({
  DatasetsPreviewStep: () => <div>DatasetsPreviewStep page</div>,
}));

jest.mock('../../src/hooks/useDatasetsSoilData', () => ({
  __esModule: true,
  useDatasetsSoilData: jest.fn().mockReturnValue({
    fileInputRef: { current: null },
    soilDataFiles: [],
    uploadingFiles: [],
    uploadErrors: [],
    uploadProgress: {},
    isContinueEnabled: false,
    isLoadingFiles: false,
    handleFiles: jest.fn(),
    handleCrsChange: jest.fn(),
    removeFile: jest.fn(),
    clearAll: jest.fn(),
    handlePrevious: jest.fn(),
    handleSaveAndContinueLater: jest.fn(),
    handleContinue: jest.fn(),
  }),
  ALLOWED_EXTENSIONS: ['.csv', '.gpkg', '.geojson', '.kml', '.kmz', '.gml', '.xlsx', '.zip'],
}));

jest.mock('../../src/contexts/IngestionFlowContext', () => ({
  IngestionFlowProvider: ({ children }: { children: React.ReactNode }) => <div data-testid="ingestion-flow-provider">{children}</div>,
}));

jest.mock('../../src/guards/IngestionFlowGuard', () => ({
  IngestionFlowGuard: () => <div data-testid="ingestion-flow-guard" />,
}));

function renderWithRouter(initialPath = ADMIN_ROOT) {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path={`${ADMIN_ROOT}/*`} element={<AdminPortalModule />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('AdminPortalModule', () => {
  beforeEach(() => {
    (useEntitlements as jest.Mock).mockReturnValue({
      can: (permission: number) =>
        [ADMIN_PORTAL_UI_MENU, ADMIN_PORTAL_DATA_MENU, ADMIN_PORTAL_LEGAL_MENU, ADMIN_PORTAL_USERS_MENU, MAP_BASED_FILTERS].includes(
          permission,
        ),
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });
  it('redirects index route to datasets publication if user has access to the Data section', async () => {
    renderWithRouter(ADMIN_ROOT);

    expect(screen.getByText('DatasetsPublication page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Datasets publication');
  });

  it('redirects index route to terms and conditions if user has no access to the Data section', async () => {
    (useEntitlements as jest.Mock).mockReturnValue({
      can: (permission: number) => permission === ADMIN_PORTAL_LEGAL_MENU,
    });
    renderWithRouter(ADMIN_ROOT);

    expect(screen.getByText('TermsAndConditions page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Terms of use');
  });

  it('renders terms and conditions page', () => {
    renderWithRouter(`${ADMIN_ROOT}/${ADMIN_ROUTES.TERMS_AND_CONDITIONS}`);

    expect(screen.getByText('TermsAndConditions page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Terms of use');
  });

  it('renders privacy policy page', () => {
    renderWithRouter(`${ADMIN_ROOT}/${ADMIN_ROUTES.PRIVACY_POLICY}`);

    expect(screen.getByText('PrivacyPolicy page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Privacy policy');
  });

  it('renders notification banner page', () => {
    renderWithRouter(`${ADMIN_ROOT}/${ADMIN_ROUTES.NOTIFICATION_BANNER}`);

    expect(screen.getByText('NotificationBanner page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Notification Banner');
  });

  it('renders map settings page', () => {
    renderWithRouter(`${ADMIN_ROOT}/${ADMIN_ROUTES.MAP}`);

    expect(screen.getByText('MapSettings page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Map settings');
  });

  it('renders look and feel page', () => {
    renderWithRouter(`${ADMIN_ROOT}/${ADMIN_ROUTES.LOOK_AND_FEEL}`);

    expect(screen.getByText('LookAndFeel page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Look & Feel');
  });

  it('renders plugins page', () => {
    renderWithRouter(`${ADMIN_ROOT}/${ADMIN_ROUTES.PLUGINS}`);

    expect(screen.getByText('Plugins page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Plugins');
  });

  it('renders datasets publication page', () => {
    renderWithRouter(`${ADMIN_ROOT}/${ADMIN_ROUTES.DATASETS}`);

    expect(screen.getByText('DatasetsPublication page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Datasets publication');
  });

  it('renders map based filters page', () => {
    renderWithRouter(`${ADMIN_ROOT}/${ADMIN_ROUTES.FILTERS}`);

    expect(screen.getByText('MapBasedFilters page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Map-based filters');
  });

  it('renders export settings page', () => {
    renderWithRouter(`${ADMIN_ROOT}/${ADMIN_ROUTES.EXPORT_SETTINGS}`);

    expect(screen.getByText('ExportSettings page')).toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('SoilHive - Export settings');
  });

  it('wraps the module in IngestionFlowProvider', () => {
    renderWithRouter();

    expect(screen.getByTestId('ingestion-flow-provider')).toBeInTheDocument();
  });

  it('renders IngestionFlowGuard inside IngestionFlowProvider', () => {
    renderWithRouter();

    const provider = screen.getByTestId('ingestion-flow-provider');
    expect(provider).toContainElement(screen.getByTestId('ingestion-flow-guard'));
  });
});
