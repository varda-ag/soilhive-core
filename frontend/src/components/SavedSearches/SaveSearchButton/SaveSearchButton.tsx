import { useContext } from 'react';
import { useTranslation } from 'react-i18next';

import BookmarkIcon from 'assets/icons/small-bookmark-icon.svg?react';
import BookmarkFilledIcon from 'assets/icons/small-bookmark-filled-icon.svg?react';
import { Button } from 'components/UI';
import { useCurrentSearch } from 'hooks/useCurrentSearch';
import { useAuthContext } from '../../../auth/AuthContextProvider';
import { SaveSearchContext } from '../SaveSearchContext';

interface Props {
  className?: string;
}

// The bookmark in the area card (SP-6150): opens the form that saves the map's search, or updates the
// saved search it already is, which the filled bookmark shows. A guest is asked to log in from it.
export function SaveSearchButton({ className }: Props) {
  const { isAuthenticated } = useAuthContext();
  const openSaveSearch = useContext(SaveSearchContext);

  if (!openSaveSearch) {
    return null;
  }
  if (!isAuthenticated) {
    return <BookmarkButton className={className} isSaved={false} onClick={openSaveSearch} />;
  }
  return <SignedInSaveSearchButton className={className} onClick={openSaveSearch} />;
}

function SignedInSaveSearchButton({ className, onClick }: Props & { onClick: () => void }) {
  const { savedSearch } = useCurrentSearch();
  return <BookmarkButton className={className} isSaved={!!savedSearch} onClick={onClick} />;
}

function BookmarkButton({ className, isSaved, onClick }: Props & { isSaved: boolean; onClick: () => void }) {
  const { t } = useTranslation('availability');
  const label = t(isSaved ? 'map_popup.update_saved_search' : 'map_popup.save_search');

  return (
    <Button
      type="tertiary"
      size="tiny"
      isIconOnly
      className={className}
      dataTestId="sh-save-search-button"
      ariaLabel={label}
      title={label}
      onClick={onClick}
    >
      {isSaved ? <BookmarkFilledIcon /> : <BookmarkIcon />}
    </Button>
  );
}
