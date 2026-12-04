import { useState } from 'react';
import classnames from 'classnames';

import PinIcon from 'assets/icons/small-map-pin-icon.svg?react';
import { Button } from 'components/UI';
import type { ComponentSizeType } from 'components/UI/types';
import useTheme from 'hooks/useTheme';
import { MoreDataUserRequest } from '../MoreDataUserRequest/MoreDataUserRequest';

import styles from './MoreDataUserRequestLink.module.scss';

interface Props {
  label: string;
  size?: ComponentSizeType;
  className?: string;
}

// Opens a request for more data about the area selected on the map. Shown only while the backend
// takes such requests: the theme config's `userRequests.moreData` (backend ADR 0087).
export function MoreDataUserRequestLink({ label, size = 'small', className }: Props) {
  const { themeConfig } = useTheme();
  const [isOpen, setIsOpen] = useState(false);

  if (themeConfig.userRequests?.moreData !== true) {
    return null;
  }
  return (
    <>
      <Button
        type="tertiary"
        size={size}
        className={classnames(styles.Link, className)}
        dataTestId="sh-more-data-user-request-link"
        onClick={() => setIsOpen(true)}
      >
        <PinIcon />
        {label}
      </Button>
      {isOpen && <MoreDataUserRequest onClose={() => setIsOpen(false)} />}
    </>
  );
}
