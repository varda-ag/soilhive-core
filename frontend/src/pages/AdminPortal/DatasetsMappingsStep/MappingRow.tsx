import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import classnames from 'classnames';
import { AutocompleteDropdown } from 'components/AutocompleteDropdown/AutocompleteDropdown';
import { Dropdown, FormMessage } from 'components/UI';
import ArrowDownIcon from 'assets/icons/dropdown-arrow-down-icon.svg?react';
import CheckIconCircle from 'assets/icons/check-icon-circle.svg?react';
import WarningIcon from 'assets/icons/small-warning-icon.svg?react';
import type { MenuOption } from 'components/UI/types';
import { linkify } from 'utilities/linkify';
import styles from './MappingRow.module.scss';

interface Props {
  columnName: string;
  // What the handlers are given, for rows whose column name may not be unique
  rowId?: string;
  isMapped: boolean;
  conceptOptions: MenuOption[];
  unitOptions: MenuOption[];
  conceptValue: string | null;
  unitValue: string | null;
  isExpanded: boolean;
  isUnitEnabled: boolean;
  isDetailsEnabled: boolean;
  isGeometryDetectedField: boolean;
  // A loaded File's row: shown with its mapping, which can no longer be changed.
  isReadOnly?: boolean;
  onToggle: (rowId: string) => void;
  onConceptChange: (rowId: string, value: string) => void;
  onUnitChange: (rowId: string, value: string) => void;
  // Why staging failed on this column
  errors?: string[];
  // Raster's depth inputs; omitted for the default variant.
  extraCell?: ReactNode;
  // The variant-specific *RowDetails panel, rendered by the caller when isExpanded && isDetailsEnabled.
  detailsContent?: ReactNode;
}

export function MappingRow({
  columnName,
  rowId = columnName,
  isMapped,
  conceptOptions,
  unitOptions,
  conceptValue,
  unitValue,
  isExpanded,
  isUnitEnabled,
  isDetailsEnabled,
  isGeometryDetectedField,
  isReadOnly = false,
  onToggle,
  onConceptChange,
  onUnitChange,
  errors = [],
  extraCell,
  detailsContent,
}: Props) {
  const { t } = useTranslation('admin');
  const hasErrors = errors.length > 0;

  return (
    <div className={styles.MappingRow} data-testid="sh-mapping-row">
      <div className={classnames(styles.RowMain, { [styles.RowMainWithExtra]: !!extraCell })}>
        <button
          className={classnames(styles.Chevron, {
            [styles.ChevronExpanded]: isExpanded,
            [styles.ChevronHidden]: !isDetailsEnabled,
          })}
          onClick={() => onToggle(rowId)}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? t('datasets.mappings.row.collapse_row') : t('datasets.mappings.row.expand_row')}
          tabIndex={isDetailsEnabled ? 0 : -1}
        >
          <ArrowDownIcon className={styles.ChevronIcon} />
        </button>

        <div className={styles.StatusIcon}>
          {isMapped ? <CheckIconCircle className={styles.CheckIcon} /> : <WarningIcon className={styles.WarningIcon} />}
        </div>

        <div className={styles.ColumnName} title={columnName}>
          {columnName}
        </div>

        <div className={styles.ConceptCell}>
          <AutocompleteDropdown
            size="small"
            options={conceptOptions}
            value={conceptValue ?? undefined}
            placeholder={t('datasets.mappings.row.select_concept')}
            onChange={code => onConceptChange(rowId, code)}
            onClear={isGeometryDetectedField || isReadOnly ? undefined : () => onConceptChange(rowId, '')}
            isDisabled={isGeometryDetectedField || isReadOnly}
            isError={hasErrors}
          />
        </div>

        <div className={styles.UnitCell}>
          <Dropdown
            size="small"
            options={unitOptions}
            value={unitValue ?? undefined}
            placeholder={t('datasets.mappings.row.unit_placeholder')}
            isDisabled={!isUnitEnabled || isReadOnly}
            onChange={value => onUnitChange(rowId, value as string)}
          />
        </div>

        {extraCell}
      </div>

      {hasErrors && (
        <div className={styles.RowErrors} data-testid="sh-mapping-row-errors">
          {errors.map((error, i) => (
            <FormMessage key={i} type="error" message={linkify(error)} />
          ))}
        </div>
      )}

      {isExpanded && isDetailsEnabled && detailsContent}
    </div>
  );
}
