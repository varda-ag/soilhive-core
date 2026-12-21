import { useCallback, useContext, useMemo, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

import BookmarkIcon from 'assets/icons/small-bookmark-icon.svg?react';
import PinIcon from 'assets/icons/small-map-pin-icon.svg?react';
import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Accordion, TextInput } from 'components/UI';
import { MapLinkOpenerContext } from 'components/MapLinkGate/MapLinkGate';
import useNotifications from 'hooks/useNotifications';
import { useDeleteSavedSearch, useFilterPanelSavedSearches } from 'hooks/useSavedSearches';
import type { SavedSearchDTO } from 'types/backend';
import { savedMapLinkSearch } from '../../../domain/mapLink';
import { useAuthContext } from '../../../auth/AuthContextProvider';

import styles from './SavedSearchesSection.module.scss';

// "Saved searches" in the filter panel (SP-6150): the signed-in user's Saved Searches listed in it
// (`show_in_filter_panel`; the profile lists them all), newest first, to open again or delete.
// Opening one clears what is picked now, puts its search in its place, and opens its area card.
// Not shown while there is none to list: for a guest, until the list loads, or with every one kept out.
export function SavedSearchesSection() {
  const { isAuthenticated } = useAuthContext();
  const savedSearches = useFilterPanelSavedSearches();

  if (!isAuthenticated || savedSearches.length === 0) {
    return null;
  }
  return <SignedInSavedSearchesSection savedSearches={savedSearches} />;
}

function SignedInSavedSearchesSection({ savedSearches }: { savedSearches: SavedSearchDTO[] }) {
  const { t, i18n } = useTranslation('availability');
  const { showNotification } = useNotifications();
  const openMapLink = useContext(MapLinkOpenerContext);
  const { mutateAsync: deleteSavedSearch } = useDeleteSavedSearch();
  const [searchTerm, setSearchTerm] = useState('');
  // The saved search being opened or deleted: it can't be clicked again meanwhile
  const [busyId, setBusyId] = useState<string>();

  const shownSearches = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return term ? savedSearches.filter(search => search.name.toLowerCase().includes(term)) : savedSearches;
  }, [savedSearches, searchTerm]);

  const formatArea = useCallback(
    (areaM2: number) => (areaM2 / 1_000_000).toLocaleString(i18n.resolvedLanguage, { maximumFractionDigits: 2 }),
    [i18n.resolvedLanguage],
  );

  const onOpen = useCallback(
    async (search: SavedSearchDTO) => {
      if (!openMapLink || busyId) return;
      setBusyId(search.id);
      try {
        await openMapLink(savedMapLinkSearch(search.map_link), { showAreaInfo: true });
      } finally {
        setBusyId(undefined);
      }
    },
    [openMapLink, busyId],
  );

  const onDelete = useCallback(
    async (event: MouseEvent, search: SavedSearchDTO) => {
      event.stopPropagation();
      if (busyId) return;
      setBusyId(search.id);
      try {
        await deleteSavedSearch(search.id);
      } catch {
        showNotification({
          id: 'saved-search-delete-failed',
          type: 'error',
          title: t('saved_searches.title'),
          message: t('saved_searches.delete_error'),
        });
      } finally {
        setBusyId(undefined);
      }
    },
    [busyId, deleteSavedSearch, showNotification, t],
  );

  return (
    <Accordion
      type="custom"
      className={styles.SavedSearchesSection}
      title={
        <span className={styles.Title}>
          <BookmarkIcon className={styles.TitleIcon} />
          {t('saved_searches.title')}
        </span>
      }
      headerLeftContent={
        <span data-testid="sh-saved-searches-count" className={styles.Count}>
          {savedSearches.length}
        </span>
      }
    >
      <div className={styles.Body}>
        <TextInput
          size="tiny"
          isSearch
          isClearable
          name="saved-searches-search"
          placeholder={t('saved_searches.search_placeholder')}
          value={searchTerm}
          onChange={setSearchTerm}
          onClear={() => setSearchTerm('')}
        />
        {shownSearches.length === 0 && <p className={styles.Message}>{t('saved_searches.no_match')}</p>}
        {shownSearches.length > 0 && (
          <ul data-testid="sh-saved-searches-list" className={styles.List}>
            {shownSearches.map(search => (
              <li key={search.id} className={styles.Item}>
                <button
                  type="button"
                  data-testid="sh-saved-search-open"
                  className={styles.Open}
                  disabled={!!busyId}
                  onClick={() => onOpen(search)}
                >
                  <PinIcon className={styles.PinIcon} />
                  <span className={styles.Text}>
                    <span className={styles.Name}>{search.name}</span>
                    {/* The map view's box is no area of the user's */}
                    {search.map_link.selection_type && (
                      <span className={styles.Area}>{t('saved_searches.area_covered', { area: formatArea(search.area_m2) })}</span>
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="sh-saved-search-delete"
                  className={styles.Delete}
                  aria-label={t('saved_searches.delete')}
                  title={t('saved_searches.delete')}
                  disabled={!!busyId}
                  onClick={event => onDelete(event, search)}
                >
                  <TrashIcon />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Accordion>
  );
}
