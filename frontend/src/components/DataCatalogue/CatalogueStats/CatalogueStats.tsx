import { useTranslation } from 'react-i18next';
import type { CatalogueStats as Stats } from 'utilities/dataCatalogue';

import styles from './CatalogueStats.module.scss';

interface Props {
  stats: Stats;
}

export function CatalogueStats({ stats }: Props) {
  const { t } = useTranslation('catalogue');

  const items = [
    stats.observations && { value: stats.observations, label: t('stats.observations') },
    stats.years && { value: stats.years.range, label: t('stats.years', { year: stats.years.first }) },
    stats.rasterLayers && { value: stats.rasterLayers, label: t('stats.raster_layers') },
    stats.depth && { value: stats.depth, label: t('stats.depth') },
  ].filter((item): item is { value: string; label: string } => !!item);

  if (!items.length) return null;

  return (
    <dl className={styles.CatalogueStats} aria-label={t('stats.aria_label')} data-testid="sh-catalogue-stats">
      {items.map(item => (
        <div key={item.label} className={styles.Item}>
          <dt className={styles.Label}>{item.label}</dt>
          <dd className={styles.Value}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
