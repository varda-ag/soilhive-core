import type { ReactNode } from 'react';
import classnames from 'classnames';
import styles from './MappingsTable.module.scss';

interface Props {
  // Rows are told apart by `rowId`, or by their column name when that is unique
  columnMappings: { columnName: string; rowId?: string }[];
  headerCells: string[];
  hasExtraColumn?: boolean;
  dataTestId: string;
  renderRow: (rowId: string) => ReactNode;
}

export function MappingsTable({ columnMappings, headerCells, hasExtraColumn = false, dataTestId, renderRow }: Props) {
  return (
    <div className={styles.MappingsTable} data-testid={dataTestId}>
      <div className={classnames(styles.Header, { [styles.HeaderWithExtra]: hasExtraColumn })}>
        <div className={styles.HeaderSpacer} />
        {headerCells.map(cell => (
          <span key={cell} className={styles.HeaderCell}>
            {cell}
          </span>
        ))}
      </div>

      <div className={styles.Rows}>{columnMappings.map(mapping => renderRow(mapping.rowId ?? mapping.columnName))}</div>
    </div>
  );
}
