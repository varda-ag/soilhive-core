import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Table } from 'components/Table/Table';
import { Button, ToggleButton } from 'components/UI';
import type { PluginConnectionRow } from 'hooks/usePluginConnections';
import { PluginType } from 'types/plugins';
import type { TableColumn } from 'types/components';
import type { LoadedPlugin } from 'utilities/moduleFederation';

import styles from './PluginsTable.module.scss';

interface Props {
  connections: PluginConnectionRow[];
  // A change is being saved: nothing else can change until it is
  isBusy: boolean;
  onSetEnabled: (url: string, enabled: boolean) => void;
  onSetLoginRequired: (url: string, required: boolean) => void;
  onRemove: (url: string) => void;
}

const typeKey = ({ type, hasMapInfoCard }: LoadedPlugin): string => {
  if (type === PluginType.SINGLE_PAGE) return hasMapInfoCard ? 'page_with_card' : 'single_page';
  return type === PluginType.NEW_TAB ? 'new_tab' : 'map_info_card';
};

// The Plugin Connections in the order they load, each switch saved as soon as it is flipped
export function PluginsTable({ connections, isBusy, onSetEnabled, onSetLoginRequired, onRemove }: Props) {
  const { t } = useTranslation('admin');

  const columns: TableColumn<PluginConnectionRow>[] = useMemo(
    () => [
      {
        name: t('plugins.columns.url'),
        value: 'url',
        bodyTemplate: ({ url }) => <span className={styles.Url}>{url}</span>,
      },
      {
        name: t('plugins.columns.type'),
        value: 'type',
        bodyTemplate: row =>
          row.loaded ? (
            t(`plugins.type.${typeKey(row.loaded)}`)
          ) : (
            <>
              <span aria-hidden="true">—</span>
              <span className={styles.Note}>{t(`plugins.type.${row.enabled ? 'not_loaded' : 'enable_first'}`)}</span>
            </>
          ),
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
        bodyTemplate: ({ url, mustBeLoggedIn, loaded }) => {
          // Locked on when the Plugin requires login itself: only shown, never saved (ADR 0056)
          const isLocked = !!loaded?.requiresAuth;
          return (
            <>
              <ToggleButton
                checked={mustBeLoggedIn || isLocked}
                disabled={isBusy || isLocked}
                ariaLabel={t('plugins.login_required_aria', { url })}
                onChange={checked => onSetLoginRequired(url, checked)}
              />
              {isLocked && <span className={styles.Note}>{t('plugins.login_locked.plugin')}</span>}
            </>
          );
        },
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
