import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import LockIcon from 'assets/icons/lock-icon.svg?react';
import TrashIcon from 'assets/icons/trash-icon.svg?react';
import WorldIcon from 'assets/icons/world-icon.svg?react';
import { Table } from 'components/Table/Table';
import { Button, ToggleButton } from 'components/UI';
import type { PluginConnectionRow } from 'hooks/usePluginConnections';
import { PluginType, type PluginAccessList } from 'types/plugins';
import type { TableColumn } from 'types/components';
import type { LoadedPlugin } from 'utilities/moduleFederation';
import { accessUnavailableReason } from 'utilities/pluginAccess';

import styles from './PluginsTable.module.scss';

interface Props {
  connections: PluginConnectionRow[];
  // By pluginId; undefined while one loads
  accessLists: Record<string, PluginAccessList | undefined>;
  // A change is being saved: nothing else can change until it is
  isBusy: boolean;
  onSetEnabled: (url: string, enabled: boolean) => void;
  onSetLoginRequired: (url: string, required: boolean) => void;
  onManageAccess: (pluginId: string) => void;
  onRemove: (url: string) => void;
}

const typeKey = ({ type, hasMapInfoCard }: LoadedPlugin): string => {
  if (type === PluginType.SINGLE_PAGE) return hasMapInfoCard ? 'page_with_card' : 'single_page';
  return type === PluginType.NEW_TAB ? 'new_tab' : 'map_info_card';
};

// The Plugin Connections in the order they load, each switch saved as soon as it is flipped
export function PluginsTable({ connections, accessLists, isBusy, onSetEnabled, onSetLoginRequired, onManageAccess, onRemove }: Props) {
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
          // Locked on while Restricted, which is saved, or when the Plugin requires login itself, which is only shown (ADR 0092)
          const isRestricted = !!(loaded && accessLists[loaded.pluginId]?.restricted);
          const lockedBy = isRestricted ? 'restricted' : loaded?.requiresAuth ? 'plugin' : null;
          return (
            <>
              <ToggleButton
                checked={mustBeLoggedIn || lockedBy !== null}
                disabled={isBusy || lockedBy !== null}
                ariaLabel={t('plugins.login_required_aria', { url })}
                onChange={checked => onSetLoginRequired(url, checked)}
              />
              {lockedBy && <span className={styles.Note}>{t(`plugins.login_locked.${lockedBy}`)}</span>}
            </>
          );
        },
      },
      {
        name: t('plugins.columns.access'),
        value: 'access',
        bodyTemplate: row => {
          const list = row.loaded ? accessLists[row.loaded.pluginId] : undefined;
          const reason = accessUnavailableReason(row, list);
          if (reason || !row.loaded) {
            return (
              <>
                <span>{t('plugins.access.unavailable')}</span>
                <span className={styles.Note}>{t(`plugins.access.reason.${reason ?? 'not_loaded'}`)}</span>
              </>
            );
          }
          const { pluginId, name } = row.loaded;
          return (
            <div className={styles.Access}>
              {list ? (
                <span className={styles.AccessStatus}>
                  {list.restricted ? (
                    <LockIcon className={styles.AccessIcon} aria-hidden />
                  ) : (
                    <WorldIcon className={styles.AccessIcon} aria-hidden />
                  )}
                  <span>{list.restricted ? t('plugins.access.restricted', { count: list.emails.length }) : t('plugins.access.open')}</span>
                </span>
              ) : (
                <span>—</span>
              )}
              <Button
                type="secondary"
                size="tiny"
                isDisabled={isBusy}
                ariaLabel={t('plugins.access.manage_aria', { name: name || pluginId })}
                onClick={() => onManageAccess(pluginId)}
              >
                {t('plugins.access.manage')}
              </Button>
            </div>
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
    [t, accessLists, isBusy, onSetEnabled, onSetLoginRequired, onManageAccess, onRemove],
  );

  return (
    <div className={styles.PluginsTable}>
      {/* cellMemo off: a row that did not change must still get the latest handlers and isBusy */}
      <Table value={connections} columns={columns} columnClassName={styles.TableColumn} dataKey="url" cellMemo={false} />
    </div>
  );
}
