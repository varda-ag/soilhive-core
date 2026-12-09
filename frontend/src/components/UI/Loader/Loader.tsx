import classnames from 'classnames';

import styles from './Loader.module.scss';

interface Props {
  // The spinner alone, with no dark layer: for a first load, with nothing under it to dim
  transparent?: boolean;
}

export function Loader({ transparent = false }: Props) {
  return (
    <div className={classnames(styles.LoaderOverlay, { [styles.Transparent]: transparent })}>
      <div className={styles.Loader}></div>
    </div>
  );
}
