import classnames from 'classnames';
import CloseIcon from '../assets/icons/small-cross-icon.svg?react';
import WarningIcon from '../assets/icons/small-warning-icon.svg?react';
import type { Selection } from '../types';

import styles from './Pill.module.scss';

// outlined: white with a grey border, not the theme's pill colours
export type PillVariant = 'filled' | 'outlined';

interface PillProps {
  selection: Selection;
  variant?: PillVariant;
  onRemove: (id: string) => void;
}

export function Pill({ selection, variant = 'filled', onRemove }: PillProps) {
  const handleRemove = () => {
    onRemove(selection.id);
  };

  return (
    <div className={classnames(styles.Pill, { [styles.Outlined]: variant === 'outlined', [styles.Disabled]: selection.disabled })}>
      <span className={styles.Label}>{selection.label}</span>
      <button type="button" className={styles.RemoveButton} onClick={handleRemove} aria-label={`Remove ${selection.label}`}>
        {selection.disabled && <WarningIcon />}
        <CloseIcon />
      </button>
    </div>
  );
}
