import { useTranslation } from 'react-i18next';
import { Button } from 'components/UI';
import { ANALYTICS_CLICKS } from 'configuration/analytics';
import { withBasePath } from 'configuration/basePath';
import { metadataPath } from 'configuration/routes';
import type { CatalogueDataset } from 'utilities/dataCatalogue';
import { DatasetMap } from '../DatasetMap/DatasetMap';

import styles from './CatalogueDatasetCard.module.scss';

interface Props {
  dataset: CatalogueDataset;
  // Still in the page, so crawlers find every Dataset (docs/adr/0088)
  isHidden?: boolean;
}

export function CatalogueDatasetCard({ dataset, isHidden = false }: Props) {
  const { t } = useTranslation('catalogue');

  return (
    <article className={styles.CatalogueDatasetCard} hidden={isHidden} data-testid="sh-catalogue-card">
      <div className={styles.Map}>
        <DatasetMap bbox={dataset.bbox} />
      </div>
      <div className={styles.Body}>
        <h2 className={styles.Name}>{dataset.name}</h2>
        {dataset.fullName && <p className={styles.FullName}>{dataset.fullName}</p>}
        <div className={styles.Facts}>
          {dataset.dataTypeLabel && (
            <p>
              {t('card.data_type')} <strong>{dataset.dataTypeLabel}</strong>
            </p>
          )}
          <p>
            {t('card.visibility')} <strong>{t(dataset.isPrivate ? 'card.private' : 'card.public')}</strong>
          </p>
        </div>
        {dataset.description && <p className={styles.Description}>{dataset.description}</p>}
        {dataset.soilProperties.length > 0 && (
          <p>
            <strong>{t('card.soil_properties')}</strong> {dataset.soilProperties.map(property => property.name).join(', ')}
          </p>
        )}
        <Button
          className={styles.MetadataButton}
          type="secondary"
          href={withBasePath(metadataPath(dataset.id))}
          dataTestId="sh-catalogue-card-metadata"
          dataAnalytics={ANALYTICS_CLICKS.METADATA_BUTTON}
          dataAnalyticsValue={dataset.id}
        >
          {t('card.metadata_info')}
        </Button>
      </div>
    </article>
  );
}
