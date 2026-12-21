import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { DeleteSavedSearchDialog } from 'components/Profile/DeleteSavedSearchDialog/DeleteSavedSearchDialog';
import { MySavedSearchesTable } from 'components/Profile/MySavedSearchesTable/MySavedSearchesTable';
import { FormMessage, Loader, TextInput } from 'components/UI';
import { useMySavedSearchRows, type MySavedSearchRow } from 'hooks/useMySavedSearchRows';
import useNotifications from 'hooks/useNotifications';
import { useDeleteSavedSearch } from 'hooks/useSavedSearches';

import pageStyles from '../ProfilePage.module.scss';
import styles from './SavedSearches.module.scss';

const matches = (row: MySavedSearchRow, query: string) =>
  row.name.toLocaleLowerCase().includes(query) || row.location.toLocaleLowerCase().includes(query);

// The user's own Saved Searches (docs/adr/0094): each one's area downloaded, listed in the map's
// filter panel or not, opened in the map, or deleted (SP-6151)
export function SavedSearches() {
  const { t } = useTranslation('profile');
  const { showNotification } = useNotifications();
  const { rows, isLoading, isError } = useMySavedSearchRows();
  const { mutateAsync: deleteSavedSearch, isPending: isDeleting } = useDeleteSavedSearch();
  const [searchText, setSearchText] = useState('');
  const [rowToDelete, setRowToDelete] = useState<MySavedSearchRow | null>(null);

  const query = searchText.trim().toLocaleLowerCase();
  const filteredRows = useMemo(() => (query ? rows.filter(row => matches(row, query)) : rows), [rows, query]);

  const confirmDelete = useCallback(async () => {
    if (!rowToDelete) return;
    try {
      await deleteSavedSearch(rowToDelete.id);
    } catch (error) {
      // 404: deleted meanwhile, e.g. in another tab, and the list read again no longer shows it
      if ((error as { status?: number } | null)?.status !== 404) {
        showNotification({
          id: 'saved_search_delete_failed',
          type: 'error',
          title: t('saved_searches.delete_failed.title'),
          message: t('saved_searches.delete_failed.message'),
        });
      }
    }
    setRowToDelete(null);
  }, [rowToDelete, deleteSavedSearch, showNotification, t]);

  const closeDialog = useCallback(() => setRowToDelete(null), []);

  return (
    <div className={pageStyles.ProfilePage}>
      <section className={pageStyles.Card}>
        <div className={pageStyles.Header}>
          <h1 className={pageStyles.Title}>{t('saved_searches.title')}</h1>
          <p className={pageStyles.Description}>{t('saved_searches.description')}</p>
        </div>
        <div className={styles.Body}>
          {/* Nothing to dim yet: the spinner on the page's white */}
          {isLoading && <Loader transparent />}
          {/* Not an empty list, which would look like no saved searches at all */}
          {!isLoading && isError && <FormMessage type="error" withBackground message={t('saved_searches.load_failed')} />}
          {!isLoading && !isError && (
            <>
              <TextInput
                className={styles.Search}
                placeholder={t('saved_searches.search_placeholder')}
                value={searchText}
                onChange={setSearchText}
                isSearch
                isClearable
              />
              <MySavedSearchesTable rows={filteredRows} isFiltered={!!query} onDelete={setRowToDelete} />
            </>
          )}
        </div>
      </section>
      {rowToDelete && (
        <DeleteSavedSearchDialog row={rowToDelete} isDeleting={isDeleting} onConfirm={confirmDelete} onCancel={closeDialog} />
      )}
    </div>
  );
}
