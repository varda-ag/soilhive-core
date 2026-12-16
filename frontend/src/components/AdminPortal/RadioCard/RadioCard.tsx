import type { ComponentType, ReactNode, SVGProps } from 'react';
import classnames from 'classnames';

import styles from './RadioCard.module.scss';

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

interface Props {
  selected: boolean;
  title: string;
  description: string;
  SelectedIcon: Icon;
  DeselectedIcon: Icon;
  onSelect: () => void;
}

// One choice of a settings page, such as a Dataset's public or private, or a Plugin's open or Restricted
export function RadioCard({ selected, title, description, SelectedIcon, DeselectedIcon, onSelect }: Props) {
  const CardIcon = selected ? SelectedIcon : DeselectedIcon;
  return (
    <div role="radio" aria-checked={selected} className={classnames(styles.RadioCard, { [styles.Selected]: selected })} onClick={onSelect}>
      <CardIcon className={styles.RadioCardIcon} />
      <div className={styles.RadioCardContent}>
        <p className={styles.RadioCardTitle}>{title}</p>
        <p className={styles.RadioCardDescription}>{description}</p>
      </div>
      <div className={classnames(styles.RadioIndicator, { [styles.RadioIndicatorSelected]: selected })} />
    </div>
  );
}

export function RadioCards({ children }: { children: ReactNode }) {
  return <div className={styles.RadioCards}>{children}</div>;
}
