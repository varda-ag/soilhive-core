import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import CodeIcon from 'assets/icons/code-icon.svg?react';
import WarningIcon from 'assets/icons/small-warning-icon.svg?react';
import FaceIdIconSelected from 'assets/icons/face-id-icon-selected.svg?react';
import FaceIdIconDeselected from 'assets/icons/face-id-icon-deselected.svg?react';
import LockCircleIconSelected from 'assets/icons/lock-circle-icon-selected.svg?react';
import LockCircleIconDeselected from 'assets/icons/lock-circle-icon-deselected.svg?react';
import LockIcon from 'assets/icons/lock-icon.svg?react';
import ShieldGlobeIcon from 'assets/icons/shield-globe-icon.svg?react';
import { Dialog } from 'components/Dialog/Dialog';
import { Button, ToggleButton } from 'components/UI';
import { AccessList } from 'components/AdminPortal/AccessList/AccessList';
import { RadioCard, RadioCards } from 'components/AdminPortal/RadioCard/RadioCard';
import { DocumentationLink } from 'components/AdminPortal/DocumentationLink/DocumentationLink';
import { INGESTION_DOCS_URL } from 'configuration/ingestion';
import { metadataPath } from 'configuration/routes';
import { useDatasetsSettings } from '../../../hooks/useDatasetsSettings';

import styles from './DatasetsSettingsPage.module.scss';

export function DatasetsSettingsPage() {
  const { t } = useTranslation('admin');
  const { id } = useParams();

  const {
    isLoading,
    isSaving,
    isEmailBasedAuth,
    hasMandatoryMetadata,
    visibility,
    setVisibility,
    allowAccessRequests,
    setAllowAccessRequests,
    access,
    isPublishWarningVisible,
    handlePublish,
    handlePublishProceed,
    handlePublishCancel,
    handleCancel,
  } = useDatasetsSettings(id);
  const allowRequestsDescriptionId = useId();

  if (isLoading || !id) return null;

  return (
    <div className={styles.DatasetsSettingsPage}>
      <div className={styles.Wrapper}>
        <div className={styles.Header}>
          <h2 className={styles.PageTitle}>{t('datasets.settings.title')}</h2>
          <div className={styles.Separator} />
          <span className={styles.DatasetName}>{id}</span>
          <div className={styles.HeaderDocumentationLink}>
            <DocumentationLink href={`${INGESTION_DOCS_URL}#publication`} />
          </div>
        </div>

        <hr className={styles.Divider} />

        <div className={styles.Section}>
          <div className={styles.SectionHeader}>
            <CodeIcon className={styles.SectionIcon} />
            <h3 className={styles.SectionTitle}>{t('datasets.settings.metadata_preview.title')}</h3>
          </div>
          <p className={styles.SectionDescription}>{t('datasets.settings.metadata_preview.description')}</p>
          <Link to={metadataPath(id)} className={styles.MetadataLink} target="_blank">
            {t('datasets.settings.metadata_preview.link')}
          </Link>
          {!hasMandatoryMetadata && (
            <div className={styles.MandatoryWarning} data-testid="mandatory-metadata-warning">
              <WarningIcon className={styles.MandatoryWarningIcon} />
              <span>{t('datasets.settings.metadata_preview.mandatory_warning')}</span>
            </div>
          )}
        </div>

        <div className={styles.Section}>
          <div className={styles.SectionHeader}>
            <LockIcon className={styles.SectionIcon} />
            <h3 className={styles.SectionTitle}>{t('datasets.settings.visibility.title')}</h3>
          </div>

          <RadioCards>
            <RadioCard
              selected={visibility === 'public'}
              title={t('datasets.settings.visibility.public.title')}
              description={t('datasets.settings.visibility.public.description')}
              SelectedIcon={FaceIdIconSelected}
              DeselectedIcon={FaceIdIconDeselected}
              onSelect={() => setVisibility('public')}
            />
            <RadioCard
              selected={visibility === 'private'}
              title={t('datasets.settings.visibility.private.title')}
              description={t('datasets.settings.visibility.private.description')}
              SelectedIcon={LockCircleIconSelected}
              DeselectedIcon={LockCircleIconDeselected}
              onSelect={() => setVisibility('private')}
            />
          </RadioCards>

          {visibility === 'private' && (
            <AccessList
              title={t('datasets.settings.access.title')}
              access={access}
              isEmailBasedAuth={isEmailBasedAuth}
              removeDialog={{
                title: t('datasets.settings.access.remove_dialog.title'),
                message: t('datasets.settings.access.remove_dialog.message'),
              }}
            >
              <div className={styles.AccessRequestsCard} data-testid="allow-access-requests">
                <div className={styles.AccessRequestsText}>
                  <p className={styles.AccessRequestsTitle}>{t('datasets.settings.access.allow_requests.title')}</p>
                  <p id={allowRequestsDescriptionId} className={styles.AccessRequestsDescription}>
                    {t('datasets.settings.access.allow_requests.description')}
                  </p>
                </div>
                <ToggleButton
                  checked={allowAccessRequests}
                  disabled={!isEmailBasedAuth}
                  ariaLabel={t('datasets.settings.access.allow_requests.title')}
                  ariaDescribedBy={allowRequestsDescriptionId}
                  onChange={setAllowAccessRequests}
                />
              </div>
            </AccessList>
          )}
        </div>
      </div>

      <div className={styles.Actions}>
        <Button type="secondary" onClick={handleCancel}>
          {t('datasets.settings.actions.cancel')}
        </Button>
        <Button type="primary" isDisabled={isSaving || !hasMandatoryMetadata} onClick={handlePublish}>
          {t('datasets.settings.actions.publish')}
        </Button>
      </div>

      <Dialog
        visible={isPublishWarningVisible}
        header={t('datasets.settings.publish_warning.title')}
        secondaryText={t('datasets.settings.publish_warning.proceed')}
        primaryText={t('datasets.settings.publish_warning.cancel')}
        className={styles.PublishWarningDialog}
        onPrimary={handlePublishCancel}
        onSecondary={handlePublishProceed}
        onClose={handlePublishCancel}
      >
        <div className={styles.PublishWarningContent}>
          <ShieldGlobeIcon className={styles.PublishWarningIcon} />
          <h4 className={styles.PublishWarningHeading}>{t('datasets.settings.publish_warning.heading')}</h4>
          <p className={styles.PublishWarningDescription}>{t('datasets.settings.publish_warning.description')}</p>
          <div className={styles.PublishWarningBox}>
            <p className={styles.PublishWarningBoxText}>
              ⚠ <strong>{t('datasets.settings.publish_warning.warning_bold')}</strong>{' '}
              {t('datasets.settings.publish_warning.warning_suffix')} ⚠
            </p>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
