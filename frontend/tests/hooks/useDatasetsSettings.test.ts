import { renderHook, act, waitFor } from '@testing-library/react';
import { useDatasetsSettings } from 'hooks/useDatasetsSettings';
import { useAuthContext } from '../../src/auth/AuthContextProvider';
import { useDataset } from 'hooks/useDatasets';
import { useDatasetEntitlements, useDatasetEntitlementsMutation } from 'hooks/useDatasetEntitlements';
import { useUpdateDatasetMutation } from 'hooks/useDatasetMutation';
import { ADMIN_PATHS } from '../../src/configuration/admin';
import { queryClientWrapper } from '../queryClientWrapper';
import useTheme from 'hooks/useTheme';

const mockNavigate = jest.fn();
const mockMutateAsync = jest.fn().mockResolvedValue({});

jest.mock('react-router', () => ({
  useNavigate: () => mockNavigate,
}));

jest.mock('../../src/auth/AuthContextProvider', () => ({
  useAuthContext: jest.fn(),
}));

jest.mock('hooks/useDatasets', () => ({
  useDataset: jest.fn(),
}));

jest.mock('hooks/useDatasetEntitlements', () => ({
  useDatasetEntitlements: jest.fn(),
  useDatasetEntitlementsMutation: jest.fn(),
}));

jest.mock('hooks/useDatasetMutation', () => ({
  useUpdateDatasetMutation: jest.fn(),
}));

jest.mock('hooks/useTheme', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const fullyFilledDataset = {
  visibility: 'public',
  name: 'Test Dataset',
  full_name: 'Test Dataset Full Name',
  version: '1.0',
  author: 'Test Author',
  description: 'A description',
  spatial_resolution: '250m',
  publication_date: '2021-06-01',
  citation: 'Test citation',
  reference_period_start: '2020-01-01',
  reference_period_stop: '2020-12-31',
  gis_datatype: 'raster',
  licenses: ['lic-1'],
  measured_properties: [{ slug: 'ph' }],
  soil_depth: { min: 0, max: 30 },
};

function setupMocks({
  isEmailBasedAuth = true,
  dataset = { visibility: 'public' } as any,
  entitlements = {},
  privacyPolicyHtml = '',
  termsAndConditionsHtml = '',
} = {}) {
  (useAuthContext as jest.Mock).mockReturnValue({ isEmailBasedAuth });
  (useDataset as jest.Mock).mockReturnValue({ data: dataset, isLoading: false });
  (useDatasetEntitlements as jest.Mock).mockReturnValue({ data: entitlements, isLoading: false });
  (useUpdateDatasetMutation as jest.Mock).mockReturnValue({ mutateAsync: mockMutateAsync, isPending: false });
  (useDatasetEntitlementsMutation as jest.Mock).mockReturnValue({ mutateAsync: mockMutateAsync, isPending: false });
  (useTheme as jest.Mock).mockReturnValue({ themeConfig: { privacyPolicyHtml, termsAndConditionsHtml } });
}

describe('useDatasetsSettings', () => {
  beforeEach(() => setupMocks());
  afterEach(() => jest.clearAllMocks());

  it('initialises visibility from dataset API response', async () => {
    setupMocks({ dataset: { visibility: 'public' } });
    const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
    await waitFor(() => expect(result.current.visibility).toBe('public'));
  });

  it('follows the saved access request setting, off when the dataset has none', async () => {
    setupMocks({ dataset: { visibility: 'private', allow_access_requests: true } });
    const { result, rerender } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
    await waitFor(() => expect(result.current.allowAccessRequests).toBe(true));
    setupMocks({ dataset: { visibility: 'private' } });
    rerender();
    await waitFor(() => expect(result.current.allowAccessRequests).toBe(false));
  });

  it('initialises accessEmails from entitlements API response, preserving capabilities', async () => {
    setupMocks({ entitlements: { 'a@example.com': ['preview'], 'b@example.com': ['download'] } });
    const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
    await waitFor(() =>
      expect(result.current.access.accessEmails).toEqual([
        { email: 'a@example.com', capabilities: ['preview'] },
        { email: 'b@example.com', capabilities: ['download'] },
      ]),
    );
  });

  it('forwards isEmailBasedAuth from the auth context when true', () => {
    setupMocks({ isEmailBasedAuth: true });
    const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
    expect(result.current.isEmailBasedAuth).toBe(true);
  });

  it('forwards isEmailBasedAuth from the auth context when false', () => {
    setupMocks({ isEmailBasedAuth: false });
    const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
    expect(result.current.isEmailBasedAuth).toBe(false);
  });

  it('initialises with empty email state and no dialogs open', () => {
    const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
    expect(result.current.access.emailInput).toBe('');
    expect(result.current.access.emailToDelete).toBeNull();
    expect(result.current.isPublishWarningVisible).toBe(false);
  });

  describe('handleEmailChange', () => {
    it('updates emailInput value', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('test@example.com'));
      expect(result.current.access.emailInput).toBe('test@example.com');
    });

    it('clears an existing emailError', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => {
        result.current.access.handleEmailChange('not-valid');
        result.current.access.handleEmailBlur();
        result.current.access.handleEmailChange('anything');
      });
      expect(result.current.access.emailError).toBe('');
    });
  });

  describe('handleEmailBlur', () => {
    it('sets error when input contains an invalid email', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('not-an-email'));
      act(() => result.current.access.handleEmailBlur());
      expect(result.current.access.emailError).toBeTruthy();
    });

    it('does not set error when input is blank', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailBlur());
      expect(result.current.access.emailError).toBe('');
    });
  });

  describe('handleAddEmail', () => {
    it('appends a valid email and clears the input', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('user@example.com'));
      act(() => result.current.access.handleAddEmail());
      expect(result.current.access.accessEmails).toEqual([{ email: 'user@example.com', capabilities: ['preview', 'download'] }]);
      expect(result.current.access.emailInput).toBe('');
    });

    it('sets error and does not add an invalid email', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('bad-email'));
      act(() => result.current.access.handleAddEmail());
      expect(result.current.access.accessEmails).toHaveLength(0);
      expect(result.current.access.emailError).toBeTruthy();
    });

    it('does not add a duplicate email', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('user@example.com'));
      act(() => result.current.access.handleAddEmail());
      act(() => result.current.access.handleEmailChange('user@example.com'));
      act(() => result.current.access.handleAddEmail());
      expect(result.current.access.accessEmails).toHaveLength(1);
    });

    it('sets error when a duplicate email is added', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('user@example.com'));
      act(() => result.current.access.handleAddEmail());
      act(() => result.current.access.handleEmailChange('user@example.com'));
      act(() => result.current.access.handleAddEmail());
      expect(result.current.access.emailError).toBeTruthy();
    });
  });

  describe('handleRequestRemoveEmail', () => {
    it('sets emailToDelete to the given address', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleRequestRemoveEmail('user@example.com'));
      expect(result.current.access.emailToDelete).toBe('user@example.com');
    });
  });

  describe('handleConfirmRemoveEmail', () => {
    it('removes the email from the list and clears emailToDelete', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('user@example.com'));
      act(() => result.current.access.handleAddEmail());
      act(() => result.current.access.handleRequestRemoveEmail('user@example.com'));
      act(() => result.current.access.handleConfirmRemoveEmail());
      expect(result.current.access.accessEmails).toEqual([]);
      expect(result.current.access.emailToDelete).toBeNull();
    });

    it('does not affect other emails in the list', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('a@example.com'));
      act(() => result.current.access.handleAddEmail());
      act(() => result.current.access.handleEmailChange('b@example.com'));
      act(() => result.current.access.handleAddEmail());
      act(() => result.current.access.handleRequestRemoveEmail('a@example.com'));
      act(() => result.current.access.handleConfirmRemoveEmail());
      expect(result.current.access.accessEmails).toEqual([{ email: 'b@example.com', capabilities: ['preview', 'download'] }]);
    });
  });

  describe('handleCancelRemoveEmail', () => {
    it('clears emailToDelete without removing the email', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('user@example.com'));
      act(() => result.current.access.handleAddEmail());
      act(() => result.current.access.handleRequestRemoveEmail('user@example.com'));
      act(() => result.current.access.handleCancelRemoveEmail());
      expect(result.current.access.emailToDelete).toBeNull();
      expect(result.current.access.accessEmails).toHaveLength(1);
    });
  });

  describe('handlePublish', () => {
    it('opens the publish warning dialog when no legal documents are configured', async () => {
      setupMocks();
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      expect(result.current.isPublishWarningVisible).toBe(true);
    });

    it('opens the publish warning dialog when legal document fields are empty strings', async () => {
      setupMocks({ privacyPolicyHtml: '', termsAndConditionsHtml: '' });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      expect(result.current.isPublishWarningVisible).toBe(true);
    });

    it('opens the publish warning dialog when legal document fields are null', async () => {
      setupMocks({ privacyPolicyHtml: null as unknown as string, termsAndConditionsHtml: null as unknown as string });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      expect(result.current.isPublishWarningVisible).toBe(true);
    });

    it('opens the publish warning dialog when legal document fields are whitespace only', async () => {
      setupMocks({ privacyPolicyHtml: '   ', termsAndConditionsHtml: '   ' });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      expect(result.current.isPublishWarningVisible).toBe(true);
    });

    it('opens the publish warning dialog when legal document fields contain only html tags', async () => {
      setupMocks({ privacyPolicyHtml: '<p></p>', termsAndConditionsHtml: '<p></p>' });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      expect(result.current.isPublishWarningVisible).toBe(true);
    });

    it('opens the publish warning dialog when only privacy policy is configured', async () => {
      setupMocks({ privacyPolicyHtml: '<p>Policy</p>' });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      expect(result.current.isPublishWarningVisible).toBe(true);
    });

    it('opens the publish warning dialog when only terms of conditions is configured', async () => {
      setupMocks({ termsAndConditionsHtml: '<p>Terms</p>' });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      expect(result.current.isPublishWarningVisible).toBe(true);
    });

    it('proceeds directly without dialog when both legal documents are configured', async () => {
      setupMocks({ privacyPolicyHtml: '<p>Policy</p>', termsAndConditionsHtml: '<p>Terms</p>' });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      expect(result.current.isPublishWarningVisible).toBe(false);
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(ADMIN_PATHS.DATASETS));
    });
  });

  describe('handlePublishProceed', () => {
    it('patches visibility and status=PUBLISHED and navigates on success', async () => {
      setupMocks({ dataset: { visibility: 'public', publication_date: '2026-07-09' } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.visibility).toBe('public'));
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'public', status: 'PUBLISHED', allow_access_requests: false });
      expect(mockNavigate).toHaveBeenCalledWith(ADMIN_PATHS.DATASETS);
    });

    it('also updates entitlements when private and emails are present', async () => {
      setupMocks({ dataset: { visibility: 'private', publication_date: '2026-07-09' } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.visibility).toBe('private'));
      act(() => result.current.access.handleEmailChange('user@example.com'));
      act(() => result.current.access.handleAddEmail());
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'private', status: 'PUBLISHED', allow_access_requests: false });
      expect(mockMutateAsync).toHaveBeenCalledWith({ 'user@example.com': ['preview', 'download'] });
    });

    it('updates entitlements with empty payload when private and no emails (revokes all access)', async () => {
      setupMocks({ dataset: { visibility: 'private', publication_date: '2026-07-09' } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.visibility).toBe('private'));
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'private', status: 'PUBLISHED', allow_access_requests: false });
      expect(mockMutateAsync).toHaveBeenCalledWith({});
    });

    it('preserves the capabilities loaded from the API rather than flattening them', async () => {
      setupMocks({
        dataset: { visibility: 'private', publication_date: '2026-07-09' },
        entitlements: { 'a@example.com': ['preview', 'obfuscate_as_points'] },
      });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.access.accessEmails).toHaveLength(1));
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ 'a@example.com': ['preview', 'obfuscate_as_points'] });
    });

    it('does not update entitlements when private but access is not email-based', async () => {
      setupMocks({
        isEmailBasedAuth: false,
        dataset: { visibility: 'private', publication_date: '2026-07-09' },
        entitlements: { 'a@example.com': ['preview'] },
      });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.visibility).toBe('private'));
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledTimes(1);
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'private', status: 'PUBLISHED' });
    });

    it('does not update entitlements when public', async () => {
      setupMocks({ dataset: { visibility: 'public', publication_date: '2026-07-09' } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.access.handleEmailChange('user@example.com'));
      act(() => result.current.access.handleAddEmail());
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledTimes(1);
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'public', status: 'PUBLISHED', allow_access_requests: false });
    });

    it('saves access requests as allowed when the admin turns them on for a private dataset', async () => {
      setupMocks({ dataset: { visibility: 'private', publication_date: '2026-07-09', allow_access_requests: false } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.visibility).toBe('private'));
      act(() => result.current.setAllowAccessRequests(true));
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'private', status: 'PUBLISHED', allow_access_requests: true });
    });

    it('saves access requests as not allowed when the admin turns them off', async () => {
      setupMocks({ dataset: { visibility: 'private', publication_date: '2026-07-09', allow_access_requests: true } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.allowAccessRequests).toBe(true));
      act(() => result.current.setAllowAccessRequests(false));
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'private', status: 'PUBLISHED', allow_access_requests: false });
    });

    it('turns access requests off when the dataset is made public', async () => {
      setupMocks({ dataset: { visibility: 'private', publication_date: '2026-07-09', allow_access_requests: true } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.allowAccessRequests).toBe(true));
      act(() => result.current.setVisibility('public'));
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'public', status: 'PUBLISHED', allow_access_requests: false });
    });

    it('turns access requests off when the dataset is made public, even when access is not email-based', async () => {
      setupMocks({
        isEmailBasedAuth: false,
        dataset: { visibility: 'private', publication_date: '2026-07-09', allow_access_requests: true },
      });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.allowAccessRequests).toBe(true));
      act(() => result.current.setVisibility('public'));
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'public', status: 'PUBLISHED', allow_access_requests: false });
    });

    it('leaves the stored access request setting of a private dataset alone when access is not email-based', async () => {
      setupMocks({
        isEmailBasedAuth: false,
        dataset: { visibility: 'private', publication_date: '2026-07-09', allow_access_requests: true },
      });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.allowAccessRequests).toBe(true));
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'private', status: 'PUBLISHED' });
    });

    it('starts the toggle off when a public dataset is made private, whatever it has saved', async () => {
      setupMocks({ dataset: { visibility: 'public', publication_date: '2026-07-09', allow_access_requests: true } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await waitFor(() => expect(result.current.visibility).toBe('public'));
      act(() => result.current.setVisibility('private'));
      expect(result.current.allowAccessRequests).toBe(false);
      await act(() => result.current.handlePublishProceed());
      expect(mockMutateAsync).toHaveBeenCalledWith({ visibility: 'private', status: 'PUBLISHED', allow_access_requests: false });
    });

    it('closes the publish warning dialog', async () => {
      setupMocks();
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      await act(() => result.current.handlePublishProceed());
      expect(result.current.isPublishWarningVisible).toBe(false);
    });
  });

  describe('handlePublishCancel', () => {
    it('closes the publish warning dialog', async () => {
      setupMocks();
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      await act(async () => result.current.handlePublish());
      act(() => result.current.handlePublishCancel());
      expect(result.current.isPublishWarningVisible).toBe(false);
    });
  });

  describe('handleCancel', () => {
    it('navigates to the datasets list', () => {
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      act(() => result.current.handleCancel());
      expect(mockNavigate).toHaveBeenCalledWith(ADMIN_PATHS.DATASETS);
    });
  });

  describe('hasMandatoryMetadata', () => {
    it('is true when all mandatory fields are present', () => {
      setupMocks({ dataset: fullyFilledDataset });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(true);
    });

    it('is false when a mandatory text field is missing', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, author: null } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is true when version is missing', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, version: null } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(true);
    });

    it('is true when citation is missing', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, citation: null } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(true);
    });

    it('is false when reference_period_start is missing', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, reference_period_start: null } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is false when reference_period_stop is missing', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, reference_period_stop: null } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is false when reference period fields are missing even if inferred', () => {
      setupMocks({
        dataset: {
          ...fullyFilledDataset,
          reference_period_start: null,
          reference_period_stop: null,
          inferred_properties: ['reference_period_start', 'reference_period_stop'],
        },
      });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is false when soil_depth is missing even if inferred', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, soil_depth: null, inferred_properties: ['soil_depth'] } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is false when licenses is empty even if inferred', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, licenses: [], inferred_properties: ['licenses'] } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is false when spatial_resolution is missing for a raster dataset', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, gis_datatype: 'raster', spatial_resolution: null } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is true when spatial_resolution is missing for a non-raster dataset', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, gis_datatype: 'point', spatial_resolution: null } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(true);
    });

    it('is false when licenses array is empty', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, licenses: [] } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is false when licenses only contains a null placeholder', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, licenses: [null] } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is false when measured_properties is empty', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, measured_properties: [] } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is false when soil_depth min is null', () => {
      setupMocks({ dataset: { ...fullyFilledDataset, soil_depth: { min: null, max: 30 } } });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });

    it('is false when dataset is null', () => {
      setupMocks({ dataset: null });
      const { result } = renderHook(() => useDatasetsSettings('dataset-123'), { wrapper: queryClientWrapper });
      expect(result.current.hasMandatoryMetadata).toBe(false);
    });
  });
});
