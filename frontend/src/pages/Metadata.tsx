import { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, Navigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useMetadata } from 'hooks/useMetadata';
import { useEntitlements, ADMIN_PORTAL_ACCESS } from 'hooks/useEntitlementsHook';
import { withBasePath } from 'configuration/basePath';
import { useAuthContext } from '../auth/AuthContextProvider';
import { IngestionStatus } from 'types/backend';
import type { FeatureCollection } from 'geojson';
import useDevice from 'hooks/useDevice';
import useNotifications from 'hooks/useNotifications';
import styles from './Metadata.module.scss';
import SoilhiveSimpleMap from 'components/Map/SoilhiveSimpleMap';
import { Logo } from 'components/Logo/Logo';
import { SiteFooter } from 'components/SiteFooter/SiteFooter';
import { Button, SplitButton, FormMessage } from 'components/UI';
import { getMetadataHeadValues } from 'utilities/buildMetadataHead';
import { upsertMeta } from 'utilities/upsertMeta';
import EyeIcon from 'assets/icons/small-eye-icon.svg?react';
import ReduceIcon from 'assets/icons/reduce-icon.svg?react';
import { EditorRow } from 'components/Metadata/EditorRow/EditorRow';
import { LicenseRow } from 'components/Metadata/LicenseRow/LicenseRow';
import { NumberRow } from 'components/Metadata/NumberRow/NumberRow';
import { RelatedResourcesRow } from 'components/Metadata/RelatedResourcesRow/RelatedResourcesRow';
import { DateRow } from 'components/Metadata/DateRow/DateRow';
import { dateStringToDDMMYYYY } from 'utilities/date';
import { boundingBoxPolygon } from 'utilities/geo';

const GIS_DATATYPE_OPTIONS = [
  { code: 'point', name: 'Point' },
  { code: 'polygonal', name: 'Polygonal' },
  { code: 'raster', name: 'Raster' },
];

export default function Metadata() {
  const { id } = useParams();
  const { t } = useTranslation('metadata');
  const [isMounted, setIsMounted] = useState(false);
  const [isMapPopupOpen, setIsMapPopupOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  useEffect(() => setIsMounted(true), []);
  const {
    dataset,
    allLicenses,
    soilProperties,
    inferredProperties,
    isLoading,
    isError,
    handleFieldChange,
    fieldErrors,
    validate,
    saveAll,
  } = useMetadata(id);
  const { can } = useEntitlements();
  const { isLoading: isAuthLoading } = useAuthContext();
  const { isMobileLayout } = useDevice();
  const { showNotification } = useNotifications();
  const isAdmin = isMounted && !isMobileLayout && can(ADMIN_PORTAL_ACCESS);

  const handleSave = useCallback(() => {
    if (!validate()) return;
    setIsSaving(true);
    saveAll({
      onSuccess: () => {
        setIsSaving(false);
        showNotification({
          id: 'metadata-save-success',
          title: t('editor.saved'),
          type: 'success',
        });
      },
      onError: error => {
        setIsSaving(false);
        showNotification({
          id: 'metadata-save-error',
          title: t('editor.failed_to_save'),
          message: error.message,
          type: 'error',
        });
      },
    });
  }, [validate, saveAll, showNotification, t]);

  useEffect(() => {
    if (!isMapPopupOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMapPopupOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMapPopupOpen]);

  const datasetBbox = dataset?.bbox;
  const bboxFeature = useMemo<FeatureCollection | undefined>(
    () =>
      datasetBbox
        ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: boundingBoxPolygon(datasetBbox) }] }
        : undefined,
    [datasetBbox],
  );

  const datasetName = dataset?.name;
  useEffect(() => {
    if (!datasetName || !id) return;
    const v = getMetadataHeadValues(datasetName, id);
    document.title = v.title;
    upsertMeta('meta[name="description"]', 'name', 'description', v.description);
    upsertMeta('meta[property="og:title"]', 'property', 'og:title', v.title);
    upsertMeta('meta[property="og:site_name"]', 'property', 'og:site_name', v.siteName);
    upsertMeta('meta[property="og:url"]', 'property', 'og:url', v.url);
    upsertMeta('meta[property="og:description"]', 'property', 'og:description', v.description);
    upsertMeta('meta[property="og:type"]', 'property', 'og:type', 'website');
    upsertMeta('meta[name="twitter:card"]', 'name', 'twitter:card', 'summary');
    upsertMeta('meta[name="twitter:title"]', 'name', 'twitter:title', v.title);
    upsertMeta('meta[name="twitter:description"]', 'name', 'twitter:description', v.description);
  }, [datasetName, id]);

  const handleCopyLink = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href);
    }
  };

  const handleMapOverlayClick = () => {
    setIsMapPopupOpen(true);
  };

  const handleShareByEmail = () => {
    const subject = datasetName ? t('share.email_subject', { name: datasetName }) : t('share.email_subject_default');
    const body = window.location.href;
    window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };

  if (isLoading) return <p>{t('loading')}</p>;
  if (isError) return <p>{t('error_load_failed')}</p>;

  if (!isAuthLoading && dataset?.status && dataset?.status !== IngestionStatus.PUBLISHED && !can(ADMIN_PORTAL_ACCESS)) {
    return <Navigate to="/" replace />;
  }

  return (
    <div className={styles.Page}>
      <div className={styles.LogoWrapper}>
        <Logo className={styles.Logo} autoHeight />
      </div>
      <div className={styles.BannerContainer}>
        <div className={styles.Banner}>
          <div className={styles.Left}>
            <h1 className={styles.Title}>{t('title', { name: datasetName })}</h1>
            <p className={styles.Introduction}>{t('introduction')}</p>
            <div className={styles.Buttons}>
              <SplitButton
                className={styles.SplitButton}
                size="medium"
                options={[
                  { code: 'copy-link', name: t('share.copy_link'), onSelect: handleCopyLink },
                  { code: 'share-email', name: t('share.share_by_email'), onSelect: handleShareByEmail },
                  // TODO: implement the PDF export functionality
                  // { code: 'export-pdf', name: 'Export PDF', onSelect: handleExportPdf },
                ]}
              >
                {t('share.button')}
              </SplitButton>
              <Button type="secondary" size="medium" href={withBasePath('/')}>
                {t('go_to_platform')}
              </Button>
            </div>
          </div>
          <div className={styles.Right}>
            <p className={styles.Caption}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path
                  fillRule="evenodd"
                  clipRule="evenodd"
                  d="M13.7231 1.52082C14.5124 1.12618 15.4354 1.09905 16.2465 1.44667L21.1818 3.56177C22.2848 4.03451 23 5.11912 23 6.31921V18.9673C23 21.1211 20.7978 22.5732 18.8182 21.7248L15.4587 20.285C15.1883 20.1691 14.8806 20.1781 14.6175 20.3097L10.2769 22.48C9.48759 22.8746 8.56458 22.9018 7.75348 22.5542L2.81824 20.4391C1.71519 19.9663 1 18.8817 1 17.6816V5.03349C1 2.87975 3.20215 1.42765 5.18176 2.27606L8.54132 3.71587C8.81169 3.83174 9.11936 3.8227 9.38246 3.69115L13.7231 1.52082ZM16 3.51695V18.3536C16.0831 18.3809 16.1654 18.4119 16.2465 18.4467L19.6061 19.8865C20.2659 20.1693 21 19.6852 21 18.9673V6.31921C21 5.91918 20.7616 5.55764 20.3939 5.40006L16 3.51695ZM14 18.3994V3.61845L10.2769 5.48001C10.1862 5.52533 10.0938 5.56581 10 5.60143V20.3824L13.7231 18.5208C13.8138 18.4755 13.9062 18.435 14 18.3994ZM7.75348 5.55416C7.83462 5.58893 7.91687 5.61995 8 5.64723V20.4839L3.60608 18.6008C3.2384 18.4432 3 18.0816 3 17.6816V5.03349C3 4.31558 3.73405 3.83155 4.39392 4.11435L7.75348 5.55416Z"
                  fill="#0F0F0F"
                />
              </svg>
              {t('map.overview')}
            </p>
            <div className={styles.MapContainer}>
              <div className={styles.Map}>
                {isMounted && (
                  <>
                    <SoilhiveSimpleMap geometryFeature={bboxFeature} geometryStyle="fill" showNavigation={false} />
                    <button type="button" className={styles.MapOverlay} onClick={handleMapOverlayClick} aria-label={t('map.view_aria')}>
                      <span className={styles.EyeBadge}>
                        <EyeIcon />
                      </span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className={styles.Content}>
        <div className={styles.DatasetProperties}>
          <div className={styles.DatasetPropertiesHeader}>
            <div className={styles.TopRow}>
              {isAdmin && !isMobileLayout && (
                <p className={styles.MandatoryFields} data-testid="sh-mandatory-fields">
                  <sup>*</sup>
                  {t('mandatory_fields')}
                </p>
              )}
              {!!dataset?.updated_at && (
                <p className={styles.LastUpdated} data-testid="sh-last-update">
                  {t('last_update', {
                    date: dateStringToDDMMYYYY(dataset.updated_at, '/'),
                  })}
                </p>
              )}
            </div>
          </div>
          <EditorRow
            label={t('fields.name')}
            value={dataset?.name}
            isEditable={isAdmin}
            placeholder={t('placeholders.name')}
            property="name"
            variant="text"
            isRequired={isAdmin}
            hasError={fieldErrors.has('name')}
            onChange={handleFieldChange}
          />
          <EditorRow
            label={t('fields.full_name')}
            value={dataset?.full_name}
            isEditable={isAdmin}
            placeholder={t('placeholders.full_name')}
            property="full_name"
            variant="text"
            isRequired={isAdmin}
            hasError={fieldErrors.has('full_name')}
            onChange={handleFieldChange}
          />
          <EditorRow
            label={t('fields.version')}
            value={dataset?.version}
            isEditable={isAdmin}
            placeholder={t('placeholders.version')}
            property="version"
            variant="text"
            onChange={handleFieldChange}
          />
          <EditorRow
            label={t('fields.description')}
            value={dataset?.description}
            isEditable={isAdmin}
            placeholder={t('placeholders.description')}
            property="description"
            isRequired={isAdmin}
            hasError={fieldErrors.has('description')}
            onChange={handleFieldChange}
          />
          <EditorRow
            label={t('fields.author')}
            value={dataset?.author}
            isEditable={isAdmin}
            placeholder={t('placeholders.author')}
            property="author"
            variant="text"
            isRequired={isAdmin}
            hasError={fieldErrors.has('author')}
            onChange={handleFieldChange}
          />
          {/* TODO: will be used in the future */}
          {/* <EditorRow
            label={t('fields.data_producer')}
            value={dataset?.data_producer}
            isEditable={isAdmin}
            placeholder="Organization responsible for data collection and production"
            property="data_producer"
            variant="text"
            onChange={handleFieldChange}
          /> */}
          {/* `variables_measured` will always be present in inferredProperties in newly ingested datasets. So it will always be uneditable. */}
          <EditorRow
            label={t('fields.variables_measured')}
            value={soilProperties?.join(', ')}
            isEditable={false}
            property="soilProperties"
            variant="text"
            onChange={handleFieldChange}
          />
          <NumberRow
            label={t('fields.min_soil_depth_cm')}
            value={(dataset?.soil_depth as { min?: number } | null | undefined)?.min}
            isEditable={isAdmin && !inferredProperties.has('soil_depth')}
            property="soil_depth_min"
            isRequired={isAdmin && !inferredProperties.has('soil_depth')}
            hasError={fieldErrors.has('soil_depth_min')}
            onChange={handleFieldChange}
          />
          <NumberRow
            label={t('fields.max_soil_depth_cm')}
            value={(dataset?.soil_depth as { max?: number } | null | undefined)?.max}
            isEditable={isAdmin && !inferredProperties.has('soil_depth')}
            property="soil_depth_max"
            isRequired={isAdmin && !inferredProperties.has('soil_depth')}
            hasError={fieldErrors.has('soil_depth_max')}
            onChange={handleFieldChange}
          />
          {/* Shown, never edited here */}
          <EditorRow
            label={t('fields.visibility')}
            value={dataset?.visibility && t(`visibility_values.${dataset.visibility}`)}
            isEditable={false}
            property="visibility"
            variant="text"
            onChange={handleFieldChange}
          />
          <EditorRow
            label={t('fields.gis_datatype')}
            value={GIS_DATATYPE_OPTIONS.find(o => o.code === dataset?.gis_datatype)?.name ?? dataset?.gis_datatype}
            isEditable={false}
            property="gis_datatype"
            variant="text"
            onChange={handleFieldChange}
          />
          {dataset?.gis_datatype === 'raster' && (
            <EditorRow
              label={t('fields.spatial_resolution')}
              value={dataset?.spatial_resolution}
              isEditable={false}
              placeholder={t('placeholders.spatial_resolution')}
              property="spatial_resolution"
              variant="text"
              onChange={handleFieldChange}
            />
          )}
          <DateRow
            label={t('fields.reference_period_start')}
            value={dataset?.reference_period_start}
            isEditable={isAdmin && !inferredProperties.has('reference_period_start')}
            property="reference_period_start"
            isRequired={isAdmin && !inferredProperties.has('reference_period_start')}
            hasError={fieldErrors.has('reference_period_start')}
            onChange={handleFieldChange}
          />
          <DateRow
            label={t('fields.reference_period_stop')}
            value={dataset?.reference_period_stop}
            isEditable={isAdmin && !inferredProperties.has('reference_period_stop')}
            property="reference_period_stop"
            isRequired={isAdmin && !inferredProperties.has('reference_period_stop')}
            hasError={fieldErrors.has('reference_period_stop')}
            onChange={handleFieldChange}
          />
          <DateRow
            label={t('fields.publication_date')}
            value={dataset?.publication_date}
            isEditable={isAdmin}
            property="publication_date"
            isRequired={isAdmin}
            hasError={fieldErrors.has('publication_date')}
            onChange={handleFieldChange}
          />
          <LicenseRow
            label={t('fields.license')}
            currentLicenseIds={dataset?.licenses ?? []}
            allLicenses={allLicenses ?? []}
            isEditable={isAdmin && !inferredProperties.has('licenses')}
            property="licenses"
            isRequired={isAdmin && !inferredProperties.has('licenses')}
            hasError={fieldErrors.has('licenses')}
            onChange={handleFieldChange}
          />
          <EditorRow
            label={t('fields.citation')}
            value={dataset?.citation}
            isEditable={isAdmin}
            placeholder={t('placeholders.citation')}
            property="citation"
            onChange={handleFieldChange}
          />
          <EditorRow
            label={t('fields.preprocessing_steps')}
            value={dataset?.preprocessing_steps}
            isEditable={isAdmin}
            placeholder={t('placeholders.preprocessing_steps')}
            displayPlaceholder="-"
            property="preprocessing_steps"
            onChange={handleFieldChange}
          />
          <RelatedResourcesRow
            label={t('fields.related_resources')}
            value={dataset?.related_resources}
            isEditable={isAdmin}
            displayPlaceholder="-"
            property="related_resources"
            onChange={handleFieldChange}
          />
          {isAdmin && (
            <div className={styles.SaveRow}>
              {fieldErrors.size > 0 && (
                <FormMessage className={styles.SaveRowError} message={t('editor.validation_error')} type="error" withBackground />
              )}
              <Button size="small" onClick={handleSave} isDisabled={isSaving || fieldErrors.size > 0}>
                {isSaving ? t('editor.saving') : t('editor.save')}
              </Button>
            </div>
          )}
        </div>
      </div>

      <SiteFooter />

      {isMapPopupOpen && (
        <div
          className={styles.MapPopupBackdrop}
          onClick={() => setIsMapPopupOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={t('map.preview_aria')}
        >
          <div className={styles.MapPopup} onClick={e => e.stopPropagation()}>
            <button
              type="button"
              className={styles.MapPopupClose}
              onClick={() => setIsMapPopupOpen(false)}
              aria-label={t('map.close_aria')}
            >
              <ReduceIcon />
            </button>
            <SoilhiveSimpleMap geometryFeature={bboxFeature} geometryStyle="fill" showNavigation={true} />
          </div>
        </div>
      )}
    </div>
  );
}
