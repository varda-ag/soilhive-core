import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CatalogueDatasetCard } from 'components/DataCatalogue/CatalogueDatasetCard/CatalogueDatasetCard';
import { CatalogueStats } from 'components/DataCatalogue/CatalogueStats/CatalogueStats';
import { SiteFooter } from 'components/SiteFooter/SiteFooter';
import { Button, Dropdown, SelectionPills, TextInput } from 'components/UI';
import { ANALYTICS_CLICKS, ANALYTICS_EVENTS } from 'configuration/analytics';
import { dataCatalogueUrl } from 'configuration/routes';
import { useCatalogueDatasets } from 'hooks/useCatalogueDatasets';
import { useDebounce } from 'hooks/useDebounce';
import { useParentFrameHeight } from 'hooks/useParentFrameHeight';
import { trackEvent, trackFilterChange } from 'utilities/analytics';
import {
  CATALOGUE_PAGE_SIZE,
  filterCatalogue,
  filtersOf,
  searchCatalogue,
  updatePicks,
  type CatalogueFilterName,
  type CatalogueFilterOption,
  type CataloguePick,
} from 'utilities/dataCatalogue';
import ArrowDownIcon from 'assets/icons/dropdown-arrow-down-icon.svg?react';
import FiltersIcon from 'assets/icons/filter2-icon.svg?react';

import styles from './DataCatalogue.module.scss';

// As the datasets sidebar's search is tracked (docs/frontend/analytics.md)
const SEARCH_TRACKING_DELAY_MS = 1000;
const MIN_TRACKED_SEARCH_LENGTH = 2;

// Open menus wider than the narrow filter fields, so the options fit with no sideways scroll: the
// Menu's own width, and more for the longer soil property names
const FILTER_MENU_MIN_WIDTH = 280;
const SOIL_PROPERTIES_MENU_MIN_WIDTH = 360;

// The filter_name values map_filter_change sends for the same filters
const TRACKED_FILTER_NAMES: Record<CatalogueFilterName, string> = {
  soilProperties: 'soil_property',
  dataTypes: 'data_type',
  access: 'data_access',
  licenses: 'data_license',
};

// Sent by name, as on the map; the others by code
const FILTERS_TRACKED_BY_NAME: CatalogueFilterName[] = ['soilProperties', 'licenses'];

const namesOf = (codes: string[], options: CatalogueFilterOption[]) =>
  codes.map(code => options.find(option => option.code === code)?.name ?? code);

const pillIdOf = (pick: CataloguePick) => `${pick.filter}:${pick.code}`;

/** Points search engines at /datasets from either route; removed on leaving if added here */
function useCanonicalLink(href: string) {
  useEffect(() => {
    let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    const isAdded = !link;
    if (!link) {
      link = document.createElement('link');
      link.rel = 'canonical';
      document.head.appendChild(link);
    }
    link.href = href;
    return () => {
      if (isAdded) link.remove();
    };
  }, [href]);
}

/** The Data catalogue, at /datasets with no header and at /data-catalogue under it (docs/adr/0088) */
export default function DataCatalogue() {
  const { t } = useTranslation('catalogue');
  const { t: tCommon } = useTranslation('common');
  const pageRef = useRef<HTMLDivElement>(null);
  const { datasets, stats, filterOptions, isLoading, isError } = useCatalogueDatasets();
  const [query, setQuery] = useState('');
  // In the order picked, as the pills show them
  const [picks, setPicks] = useState<CataloguePick[]>([]);
  const [visibleCount, setVisibleCount] = useState(CATALOGUE_PAGE_SIZE);
  // "Show more filters" shows License for the rest of the visit
  const [isLicenseShown, setIsLicenseShown] = useState(false);
  const { value: settledQuery } = useDebounce(query, SEARCH_TRACKING_DELAY_MS);
  const hasTyped = useRef(false);

  useParentFrameHeight(pageRef);
  useCanonicalLink(dataCatalogueUrl());

  const filters = useMemo(() => filtersOf(picks), [picks]);
  const matches = useMemo(() => filterCatalogue(searchCatalogue(datasets, query), filters), [datasets, query, filters]);
  const shownIds = useMemo(() => new Set(matches.slice(0, visibleCount).map(dataset => dataset.id)), [matches, visibleCount]);

  useEffect(() => {
    const text = settledQuery.trim();
    if (!hasTyped.current || text.length < MIN_TRACKED_SEARCH_LENGTH) return;
    trackEvent(ANALYTICS_EVENTS.CATALOGUE_SEARCH, {
      catalogue_search_text: text,
      result_count: filterCatalogue(searchCatalogue(datasets, text), filters).length,
    });
    // datasets and filters are read when the text settles, not watched: neither changing makes a new search
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settledQuery]);

  const onSearch = (value: string) => {
    hasTyped.current = true;
    setQuery(value);
    setVisibleCount(CATALOGUE_PAGE_SIZE);
  };

  const onFilterChange = (filter: CatalogueFilterName, selected: string | string[]) => {
    const next = Array.isArray(selected) ? selected : [selected];
    const names = (codes: string[]) => (FILTERS_TRACKED_BY_NAME.includes(filter) ? namesOf(codes, filterOptions[filter]) : codes);
    trackFilterChange(ANALYTICS_EVENTS.CATALOGUE_FILTER_CHANGE, TRACKED_FILTER_NAMES[filter], names(filters[filter]), names(next));
    setPicks(current => updatePicks(current, filter, next));
    setVisibleCount(CATALOGUE_PAGE_SIZE);
  };

  const pills = picks.map(pick => ({ id: pillIdOf(pick), label: namesOf([pick.code], filterOptions[pick.filter])[0] }));

  const onPillRemove = (id: string) => {
    const pick = picks.find(candidate => pillIdOf(candidate) === id);
    if (!pick) return;
    const rest = filters[pick.filter].filter(code => code !== pick.code);
    onFilterChange(pick.filter, rest);
  };

  const hasFailed = isError && !datasets.length;
  // None while loading or failed, or with no license to offer
  const showsMoreFiltersButton = !isLicenseShown && !!filterOptions.licenses.length;

  return (
    <div ref={pageRef} className={styles.Page}>
      <main className={styles.Main}>
        <section className={styles.Intro}>
          <div className={styles.IntroText}>
            <h1 className={styles.Title}>{t('title')}</h1>
            <p>{t('intro_sources')}</p>
            <p>{t('intro_access')}</p>
          </div>
          {!hasFailed && <CatalogueStats stats={stats} />}
        </section>

        <section className={styles.Search}>
          <h2 className={styles.SearchTitle}>{t('search.title')}</h2>
          <TextInput
            className={styles.SearchInput}
            size="medium"
            isSearch
            value={query}
            placeholder={t('search.placeholder')}
            onChange={onSearch}
          />
          <Dropdown
            className={styles.Filter}
            name="soilProperties"
            options={filterOptions.soilProperties}
            value={filters.soilProperties}
            placeholder={t('filters.soil_properties')}
            menuMinWidth={SOIL_PROPERTIES_MENU_MIN_WIDTH}
            isMultiselect
            showSelectedCheckIcon
            onChange={selected => onFilterChange('soilProperties', selected)}
          />
          <Dropdown
            className={styles.Filter}
            name="dataTypes"
            options={filterOptions.dataTypes}
            value={filters.dataTypes}
            placeholder={t('filters.data_type')}
            menuMinWidth={FILTER_MENU_MIN_WIDTH}
            isMultiselect
            showSelectedCheckIcon
            onChange={selected => onFilterChange('dataTypes', selected)}
          />
          <Dropdown
            className={styles.Filter}
            name="access"
            options={filterOptions.access}
            value={filters.access}
            placeholder={t('filters.access')}
            menuMinWidth={FILTER_MENU_MIN_WIDTH}
            isMultiselect
            showSelectedCheckIcon
            onChange={selected => onFilterChange('access', selected)}
          />
          {isLicenseShown && (
            <Dropdown
              className={styles.License}
              name="licenses"
              options={filterOptions.licenses}
              value={filters.licenses}
              placeholder={t('filters.license')}
              menuMinWidth={FILTER_MENU_MIN_WIDTH}
              isMultiselect
              showSelectedCheckIcon
              onChange={selected => onFilterChange('licenses', selected)}
            />
          )}
          {(!!pills.length || showsMoreFiltersButton) && (
            <div className={styles.PillsRow}>
              <SelectionPills className={styles.Pills} variant="outlined" selections={pills} onRemove={onPillRemove} />
              {showsMoreFiltersButton && (
                <Button
                  className={styles.MoreFilters}
                  type="tertiary"
                  dataTestId="sh-catalogue-more-filters"
                  onClick={() => setIsLicenseShown(true)}
                >
                  <FiltersIcon aria-hidden /> {t('show_more_filters')}
                </Button>
              )}
            </div>
          )}
        </section>

        {hasFailed && <p className={styles.Message}>{t('load_error')}</p>}
        {!hasFailed && isLoading && !datasets.length && <p className={styles.Message}>{tCommon('loading')}</p>}
        {!hasFailed && !!datasets.length && !matches.length && <p className={styles.Message}>{t('no_results')}</p>}

        <div className={styles.Cards}>
          {datasets.map(dataset => (
            <CatalogueDatasetCard key={dataset.id} dataset={dataset} isHidden={!shownIds.has(dataset.id)} />
          ))}
        </div>

        {matches.length > visibleCount && (
          <Button
            className={styles.ShowMore}
            type="tertiary"
            dataTestId="sh-catalogue-show-more"
            dataAnalytics={ANALYTICS_CLICKS.SHOW_MORE_BUTTON}
            onClick={() => setVisibleCount(count => count + CATALOGUE_PAGE_SIZE)}
          >
            {t('show_more')} <ArrowDownIcon />
          </Button>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
