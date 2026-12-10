import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Skeleton from 'react-loading-skeleton';
import 'react-loading-skeleton/dist/skeleton.css';
import { Accordion, FormMessage, SelectionPills } from 'components/UI';
import { Checkbox } from 'components/UI/Checkbox/Checkbox';
import NewTabIcon from 'assets/icons/small-new-tab-icon.svg?react';
import useDevice from 'hooks/useDevice';
import { useLicenseFilters } from 'hooks/useLicenseFilters';

import styles from './LicenseFilter.module.scss';

export function LicenseFilter() {
  const { t } = useTranslation('availability');
  const { isMobileLayout } = useDevice();
  const [searchTerm, setSearchTerm] = useState('');
  const { isLoading, hasNoOptions, availableOptions, selectedIds, pillSelections, handleOnChange, handlePillRemove } = useLicenseFilters();

  const shownOptions = availableOptions.filter(option => option.name.toLowerCase().includes(searchTerm.toLowerCase()));

  const handleCheckboxChange = (id: string, checked: boolean) =>
    handleOnChange(checked ? [...selectedIds, id] : selectedIds.filter(selectedId => selectedId !== id));

  return (
    <Accordion
      title={t('filtering_sidebar_content.data_license', 'License')}
      type="secondary"
      pillsSlot={
        pillSelections.length > 0 && <SelectionPills className={styles.Pills} selections={pillSelections} onRemove={handlePillRemove} />
      }
    >
      <div className={styles.Content}>
        {isLoading ? (
          <span data-testid="skeleton-container-data-license">
            <Skeleton height={120} />
          </span>
        ) : hasNoOptions ? (
          <FormMessage message={t('filter.no_filter_available', 'No filter is available')} type="warning" withBackground={true} />
        ) : (
          <>
            <input
              type="text"
              placeholder={t('filter.search_license', 'Search license')}
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className={styles.SearchInput}
            />
            <div className={styles.CheckboxList}>
              {shownOptions.map(option => (
                <div key={option.id} className={styles.Option} title={option.name}>
                  <Checkbox
                    className={styles.Checkbox}
                    labelClassName={styles.Label}
                    label={option.name}
                    size={isMobileLayout ? 'medium' : 'small'}
                    value={selectedIds.includes(option.id)}
                    onChange={(checked: boolean) => handleCheckboxChange(option.id, checked)}
                  />
                  {option.url ? (
                    <a
                      href={option.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.Link}
                      aria-label={t('filter.open_license', { name: option.name, defaultValue: 'Open {{name}} in a new tab' })}
                      data-testid={`sh-license-link-${option.id}`}
                    >
                      <NewTabIcon />
                    </a>
                  ) : (
                    <span className={styles.NoLink} aria-hidden="true" />
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Accordion>
  );
}
