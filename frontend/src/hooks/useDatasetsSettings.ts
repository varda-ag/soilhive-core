import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ADMIN_PATHS } from '../configuration/admin';
import { hasTextContent } from '../utilities/validation';
import { useAuthContext } from '../auth/AuthContextProvider';
import { useDataset } from './useDatasets';
import { useUpdateDatasetMutation } from './useDatasetMutation';
import { IngestionStatus } from 'types/backend';
import type { Dataset, DatasetEntitlements, EntitlementCapability } from 'types/backend';
import { useDatasetEntitlements, useDatasetEntitlementsMutation } from './useDatasetEntitlements';
import { useAccessEmails } from './useAccessEmails';
import useTheme from './useTheme';
import { dateStringToYYYYMMDD } from 'utilities/date';

export type Visibility = 'public' | 'private';

export type { AccessEmail } from './useAccessEmails';

// What a newly added email is granted. Emails loaded from the API keep whatever they already have.
const DEFAULT_CAPABILITIES: EntitlementCapability[] = ['preview', 'download'];

export function useDatasetsSettings(datasetId: string | undefined) {
  const navigate = useNavigate();

  const queryClient = useQueryClient();
  const { themeConfig } = useTheme();
  const { isEmailBasedAuth } = useAuthContext();

  const { data: dataset, isLoading: isDatasetLoading } = useDataset(datasetId);
  const { data: entitlements, isLoading: isEntitlementsLoading } = useDatasetEntitlements(datasetId);
  const updateDataset = useUpdateDatasetMutation(datasetId ?? '');
  const updateEntitlements = useDatasetEntitlementsMutation(datasetId ?? '');

  const [visibility, setVisibility] = useState<Visibility>('private');
  const [allowAccessRequests, setAllowAccessRequests] = useState(false);
  const access = useAccessEmails<EntitlementCapability>(DEFAULT_CAPABILITIES);
  const { accessEmails, setAccessEmails } = access;
  const [isPublishWarningVisible, setIsPublishWarningVisible] = useState(false);

  useEffect(() => {
    if (dataset?.visibility) {
      setVisibility(dataset.visibility as Visibility);
    }
  }, [dataset?.visibility]);

  // Only a private dataset's saved value counts: a public one takes no access requests, so making it
  // private here starts with the toggle off, even if the API left the flag on.
  useEffect(() => {
    setAllowAccessRequests(dataset?.visibility === 'private' && !!dataset.allow_access_requests);
  }, [dataset?.visibility, dataset?.allow_access_requests]);

  useEffect(() => {
    if (entitlements) {
      setAccessEmails(Object.entries(entitlements).map(([email, capabilities]) => ({ email, capabilities })));
    }
  }, [entitlements, setAccessEmails]);

  const isLoading = isDatasetLoading || isEntitlementsLoading;
  const isSaving = updateDataset.isPending || updateEntitlements.isPending;

  const requiredTextFields: (string | null | undefined)[] = [
    dataset?.name,
    dataset?.full_name,
    dataset?.author,
    dataset?.description,
    dataset?.gis_datatype,
    dataset?.reference_period_start,
    dataset?.reference_period_stop,
  ];

  if (dataset?.gis_datatype === 'raster') {
    requiredTextFields.push(dataset?.spatial_resolution);
  }

  const soilDepth = dataset?.soil_depth as { min?: number; max?: number } | null | undefined;
  const hasSoilDepth = soilDepth?.min != null && soilDepth?.max != null;
  // `dataset.licenses` can come back from the API as a placeholder array like `[null]` (a slot
  // reserved for a license that was never set) rather than `[]`, so a plain length check isn't
  // enough — at least one entry must actually resolve to a license id.
  const hasLicenses = Array.isArray(dataset?.licenses) && dataset.licenses.some(licenseId => !!licenseId);

  const hasMandatoryMetadata =
    !!dataset &&
    requiredTextFields.every(v => typeof v === 'string' && v.trim().length > 0) &&
    Array.isArray(dataset.measured_properties) &&
    dataset.measured_properties.length > 0 &&
    hasSoilDepth &&
    hasLicenses;

  async function handlePublish() {
    const hasLegalDocs = hasTextContent(themeConfig.privacyPolicyHtml) && hasTextContent(themeConfig.termsAndConditionsHtml);
    if (hasLegalDocs) {
      await handlePublishProceed();
    } else {
      setIsPublishWarningVisible(true);
    }
  }

  async function handlePublishProceed() {
    setIsPublishWarningVisible(false);

    const datasetUpdateData: Partial<Dataset> = {
      visibility,
      status: IngestionStatus.PUBLISHED,
    };

    if (!dataset?.publication_date) {
      datasetUpdateData.publication_date = dateStringToYYYYMMDD(new Date());
    }
    // A public dataset takes no access requests, so making it public turns them off, however users
    // sign in. A private one's setting is left out when access is not email-based, like the access
    // list below: the toggle is disabled then, and an access request can only come from a user
    // whose token carries an email.
    if (visibility === 'public') {
      datasetUpdateData.allow_access_requests = false;
    } else if (isEmailBasedAuth) {
      datasetUpdateData.allow_access_requests = allowAccessRequests;
    }
    await updateDataset.mutateAsync(datasetUpdateData);
    await queryClient.invalidateQueries({ queryKey: ['dataset', datasetId] });
    await queryClient.invalidateQueries({ queryKey: ['datasets'] });
    // Skipped when access is not email-based: the grant form is disabled in that case, so writing
    // back a list the data admin cannot manage would silently rewrite it. The PUT is a full
    // replace per dataset (backend `EntitlementService.setEntityEntitlements`), not a merge.
    if (visibility === 'private' && isEmailBasedAuth) {
      const payload: DatasetEntitlements = Object.fromEntries(accessEmails.map(({ email, capabilities }) => [email, capabilities]));
      await updateEntitlements.mutateAsync(payload);
      await queryClient.invalidateQueries({ queryKey: ['dataset-entitlements', datasetId] });
    }

    navigate(ADMIN_PATHS.DATASETS);
  }

  function handlePublishCancel() {
    setIsPublishWarningVisible(false);
  }

  function handleCancel() {
    navigate(ADMIN_PATHS.DATASETS);
  }

  return {
    isLoading,
    isSaving,
    isEmailBasedAuth,
    hasMandatoryMetadata,
    visibility,
    setVisibility,
    allowAccessRequests,
    setAllowAccessRequests,
    access,
    emailInput: access.emailInput,
    emailError: access.emailError,
    accessEmails,
    emailToDelete: access.emailToDelete,
    isPublishWarningVisible,
    handleEmailChange: access.handleEmailChange,
    handleEmailBlur: access.handleEmailBlur,
    handleAddEmail: access.handleAddEmail,
    handleRequestRemoveEmail: access.handleRequestRemoveEmail,
    handleConfirmRemoveEmail: access.handleConfirmRemoveEmail,
    handleCancelRemoveEmail: access.handleCancelRemoveEmail,
    handlePublish,
    handlePublishProceed,
    handlePublishCancel,
    handleCancel,
  };
}
