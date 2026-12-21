import { useContext } from 'react';
import classnames from 'classnames';

import ClipboardPlusIcon from 'assets/icons/small-clipboard-plus-icon.svg?react';
import PinIcon from 'assets/icons/small-map-pin-icon.svg?react';
import { Button } from 'components/UI';
import useTheme from 'hooks/useTheme';
import { MoreDataUserRequestContext } from '../MoreDataUserRequestContext';

import styles from './MoreDataUserRequestLink.module.scss';

interface Props {
  label: string;
  className?: string;
  // An icon alone, with the label as its name and tooltip (the area card's icon row, SP-6150)
  isIconOnly?: boolean;
}

// Opens a request for more data about the area selected on the map, in the form the page holds
// (MoreDataUserRequestContext). Shown only while the backend takes such requests: the theme
// config's `userRequests.moreData` (backend ADR 0087).
export function MoreDataUserRequestLink({ label, className, isIconOnly = false }: Props) {
  const { themeConfig } = useTheme();
  const openRequest = useContext(MoreDataUserRequestContext);

  if (themeConfig.userRequests?.moreData !== true || !openRequest) {
    return null;
  }
  if (isIconOnly) {
    return (
      <Button
        type="tertiary"
        size="tiny"
        isIconOnly
        className={className}
        dataTestId="sh-more-data-user-request-link"
        ariaLabel={label}
        title={label}
        onClick={() => openRequest()}
      >
        <ClipboardPlusIcon />
      </Button>
    );
  }
  return (
    <Button
      type="tertiary"
      size="tiny"
      className={classnames(styles.Link, className)}
      dataTestId="sh-more-data-user-request-link"
      onClick={() => openRequest()}
    >
      <PinIcon />
      {label}
    </Button>
  );
}
