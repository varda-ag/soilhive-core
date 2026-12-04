import { useContext } from 'react';
import classnames from 'classnames';

import PinIcon from 'assets/icons/small-map-pin-icon.svg?react';
import { Button } from 'components/UI';
import useTheme from 'hooks/useTheme';
import { MoreDataUserRequestContext } from '../MoreDataUserRequestContext';

import styles from './MoreDataUserRequestLink.module.scss';

interface Props {
  label: string;
  className?: string;
}

// Opens a request for more data about the area selected on the map, in the form the page holds
// (MoreDataUserRequestContext). Shown only while the backend takes such requests: the theme
// config's `userRequests.moreData` (backend ADR 0087).
export function MoreDataUserRequestLink({ label, className }: Props) {
  const { themeConfig } = useTheme();
  const openRequest = useContext(MoreDataUserRequestContext);

  if (themeConfig.userRequests?.moreData !== true || !openRequest) {
    return null;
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
