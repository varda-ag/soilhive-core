import classnames from 'classnames';
import { Pill, type PillVariant } from './Pill';
import type { Selection } from '../types';
import styles from './SelectionPills.module.scss';

interface SelectionPillsProps {
  selections: Selection[];
  variant?: PillVariant;
  className?: string;
  onRemove: (id: string) => void;
}

export function SelectionPills({ selections, variant, className, onRemove }: SelectionPillsProps) {
  if (selections.length === 0) {
    return null;
  }

  return (
    <div className={classnames(styles.SelectionPills, className)}>
      {selections.map(selection => (
        <Pill key={selection.id} selection={selection} variant={variant} onRemove={onRemove} />
      ))}
    </div>
  );
}
