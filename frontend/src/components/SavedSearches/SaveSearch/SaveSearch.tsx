import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCurrentSearch, type CurrentSearch } from 'hooks/useCurrentSearch';
import useNotifications from 'hooks/useNotifications';
import { SAVED_SEARCH_NAME_MAX_LENGTH, useSavedSearches, useSaveSearch } from 'hooks/useSavedSearches';
import { useAuthContext } from '../../../auth/AuthContextProvider';
import { SaveSearchDialog, type SaveSearchFormValues } from '../SaveSearchDialog/SaveSearchDialog';
import { SaveSearchSignInDialog } from '../SaveSearchSignInDialog/SaveSearchSignInDialog';

interface Props {
  onClose: () => void;
}

// From the bookmark in the area card (SP-6150) to the map's search saved under a name. A search that
// is saved already is updated instead: its name, whether the filter panel lists it, and the search as
// the map shows it now. A guest is asked to log in or register first.
export function SaveSearch({ onClose }: Props) {
  const { isAuthenticated } = useAuthContext();

  if (!isAuthenticated) {
    return <SaveSearchSignInDialog onClose={onClose} />;
  }
  return <SignedInSaveSearch onClose={onClose} />;
}

function SignedInSaveSearch({ onClose }: Props) {
  const { isPending } = useSavedSearches();
  const currentSearch = useCurrentSearch();

  // Waits for the list, which says whether to update, and for the names the new name starts with
  if (isPending || (!currentSearch.savedSearch && currentSearch.summary === undefined)) {
    return null;
  }
  return <SaveSearchForm currentSearch={currentSearch} onClose={onClose} />;
}

function SaveSearchForm({ currentSearch, onClose }: Props & { currentSearch: CurrentSearch }) {
  const { t } = useTranslation('availability');
  const { showNotification } = useNotifications();
  const { mutateAsync: saveSearch, isPending: isSubmitting } = useSaveSearch();
  const [saveError, setSaveError] = useState<string>();
  const { mapLink } = currentSearch;

  // Taken once, on opening: the search can't change behind the dialog. Cut to what the form takes,
  // so a long name doesn't open it with an error.
  const [target] = useState(() => ({
    id: currentSearch.savedSearch?.id,
    name: (currentSearch.savedSearch?.name ?? currentSearch.summary ?? '').slice(0, SAVED_SEARCH_NAME_MAX_LENGTH),
    // A new one is listed in the filter panel only if the user ticks it
    showInFilterPanel: currentSearch.savedSearch?.show_in_filter_panel ?? false,
  }));

  const onSubmit = useCallback(
    async ({ name, showInFilterPanel }: SaveSearchFormValues) => {
      if (!mapLink) return;
      setSaveError(undefined);
      try {
        await saveSearch({ id: target.id, name, showInFilterPanel, mapLink });
        showNotification({
          id: 'saved-search-saved',
          type: 'success',
          title: t('saved_searches.saved_title'),
          message: t('saved_searches.saved_message', { name }),
        });
        onClose();
      } catch (error) {
        const isAtLimit = (error as { status?: number })?.status === 429;
        setSaveError(t(isAtLimit ? 'saved_searches.dialog.limit_error' : 'saved_searches.dialog.error'));
      }
    },
    [mapLink, target.id, saveSearch, showNotification, t, onClose],
  );

  return (
    <SaveSearchDialog
      initialName={target.name}
      initialShowInFilterPanel={target.showInFilterPanel}
      isUpdate={!!target.id}
      isWaiting={!mapLink}
      isSubmitting={isSubmitting}
      saveError={saveError}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
}
