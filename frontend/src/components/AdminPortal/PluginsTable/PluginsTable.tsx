import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Table } from 'components/Table/Table';
import { Button, ToggleButton } from 'components/UI';
import type { Plugin } from 'types/plugins';
import type { TableColumn } from 'types/components';

import styles from './PluginsTable.module.scss';

interface Props {
  connections: Plugin[];
  // A change is being saved: nothing else can change until it is
  isBusy: boolean;
  onSetEnabled: (url: string, enabled: boolean) => void;
  onSetLoginRequired: (url: string, required: boolean) => void;
  onRemove: (url: string) => void;
}

// The Plugin Connections in the order they load, each switch saved as soon as it is flipped
export function PluginsTable({ connections, isBusy, onSetEnabled, onSetLoginRequired, onRemove }: Props) {
  const { t } = useTranslation('admin');

  const columns: TableColumn<Plugin>[] = useMemo(
    () => [
      {
        name: t('plugins.columns.url'),
        value: 'url',
        bodyTemplate: ({ url }) => <span className={styles.Url}>{url}</span>,
      },
      {
        name: t('plugins.columns.enabled'),
        value: 'enabled',
        bodyClassName: styles.SwitchCell,
        bodyTemplate: ({ url, enabled }) => (
          <ToggleButton
            checked={enabled}
            disabled={isBusy}
            ariaLabel={t('plugins.enabled_aria', { url })}
            onChange={checked => onSetEnabled(url, checked)}
          />
        ),
      },
      {
        name: t('plugins.columns.login_required'),
        value: 'mustBeLoggedIn',
        bodyClassName: styles.SwitchCell,
        bodyTemplate: ({ url, mustBeLoggedIn }) => (
          <ToggleButton
            checked={mustBeLoggedIn}
            disabled={isBusy}
            ariaLabel={t('plugins.login_required_aria', { url })}
            onChange={checked => onSetLoginRequired(url, checked)}
          />
        ),
      },
      {
        name: '',
        value: 'remove',
        bodyClassName: styles.ActionCell,
        bodyTemplate: ({ url }) => (
          <Button
            type="tertiary"
            isIconOnly
            isDisabled={isBusy}
            ariaLabel={t('plugins.remove_aria', { url })}
            onClick={() => onRemove(url)}
          >
            <TrashIcon />
          </Button>
        ),
      },
    ],
    [t, isBusy, onSetEnabled, onSetLoginRequired, onRemove],
  );

  return (
    <div className={styles.PluginsTable}>
      {/* cellMemo off: a row that did not change must still get the latest handlers and isBusy */}
      <Table value={connections} columns={columns} columnClassName={styles.TableColumn} dataKey="url" cellMemo={false} />
    </div>
  );
}
