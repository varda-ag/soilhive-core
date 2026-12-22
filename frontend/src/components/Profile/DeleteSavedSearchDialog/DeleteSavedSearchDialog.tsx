import { Trans, useTranslation } from 'react-i18next';

import { DeleteUserRequestDialog } from 'components/Profile/DeleteUserRequestDialog/DeleteUserRequestDialog';
import type { MySavedSearchRow } from 'hooks/useMySavedSearchRows';

interface Props {
  row: MySavedSearchRow;
  isDeleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// Asks before deleting one of the user's own Saved Searches, named as they named it
export function DeleteSavedSearchDialog({ row, isDeleting, onConfirm, onCancel }: Props) {
  const { t } = useTranslation('profile');

  return (
    <DeleteUserRequestDialog
      title={t('saved_searches.delete_dialog.title')}
      isDeleting={isDeleting}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>
        {/* The user typed the name, so it is escaped before Trans reads the text as markup and
            unescaped after: a "<" in it shows as typed and never turns into a tag */}
        <Trans
          t={t}
          i18nKey="saved_searches.delete_dialog.text"
          components={{ strong: <strong /> }}
          values={{ name: row.name }}
          tOptions={{ interpolation: { escapeValue: true } }}
          shouldUnescape
        />
      </p>
    </DeleteUserRequestDialog>
  );
}
