import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import BookmarkImage from 'assets/images/saved-search-bookmark.svg?react';
import { Dialog } from 'components/Dialog/Dialog';
import { Checkbox, FormMessage, TextInput } from 'components/UI';
import { SAVED_SEARCH_NAME_MAX_LENGTH } from 'hooks/useSavedSearches';

import styles from './SaveSearchDialog.module.scss';

export type SaveSearchFormValues = {
  name: string;
  showInFilterPanel: boolean;
};

interface Props {
  initialName: string;
  initialShowInFilterPanel: boolean;
  // Whether it writes over a saved search: the form then says "Update"
  isUpdate: boolean;
  // While the map saves its Filters, which the saved search names: the user can type, but not save yet
  isWaiting?: boolean;
  isSubmitting?: boolean;
  // Why the last save failed. In the form, not in a toast, which the dialog would cover.
  saveError?: string;
  onClose: () => void;
  onSubmit: (values: SaveSearchFormValues) => void;
}

// The "Save your search for later" form (SP-6150): the name a search on the map is saved under, and
// whether the map's filter panel lists it. The profile lists them all.
export function SaveSearchDialog({
  initialName,
  initialShowInFilterPanel,
  isUpdate,
  isWaiting = false,
  isSubmitting = false,
  saveError,
  onClose,
  onSubmit,
}: Props) {
  const { t } = useTranslation('availability');
  const [name, setName] = useState(initialName);
  const [showInFilterPanel, setShowInFilterPanel] = useState(initialShowInFilterPanel);

  const isTooLong = name.length > SAVED_SEARCH_NAME_MAX_LENGTH;
  const tooLongMessage = isTooLong ? t('saved_searches.dialog.too_long', { max: SAVED_SEARCH_NAME_MAX_LENGTH }) : undefined;
  const isComplete = name.trim() !== '' && !isTooLong;

  return (
    <Dialog
      visible
      header={t(isUpdate ? 'saved_searches.dialog.update_title' : 'saved_searches.dialog.save_title')}
      className={styles.SaveSearchDialog}
      contentClassName={styles.Content}
      secondaryText={t('saved_searches.dialog.cancel')}
      primaryText={t(isUpdate ? 'saved_searches.dialog.update' : 'saved_searches.dialog.save')}
      isLoading={isSubmitting}
      isPrimaryDisabled={!isComplete || isWaiting}
      onPrimary={() => onSubmit({ name: name.trim(), showInFilterPanel })}
      onSecondary={onClose}
      onClose={onClose}
    >
      <BookmarkImage className={styles.Image} aria-hidden="true" />
      <p className={styles.Text}>
        <Trans t={t} i18nKey="saved_searches.dialog.text" components={{ strong: <strong /> }} />
      </p>
      <div className={styles.Fields}>
        <TextInput
          name="name"
          label={t('saved_searches.dialog.name')}
          value={name}
          isRequired
          isError={isTooLong}
          errorMessage={tooLongMessage}
          onChange={setName}
        />
        <Checkbox
          className={styles.ShowInFilterPanel}
          name="show-in-filter-panel"
          size="small"
          label={t('saved_searches.dialog.show_in_filter_panel')}
          value={showInFilterPanel}
          onChange={setShowInFilterPanel}
        />
      </div>
      {!!saveError && <FormMessage type="error" withBackground message={saveError} />}
    </Dialog>
  );
}
