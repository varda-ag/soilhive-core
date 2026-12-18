import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';

import useTheme from './useTheme';
import useRemotes from './useRemotes';
import useNotifications from './useNotifications';
import { isConfigSaveRefusal } from './useConfig';
import { pluginAccessListKey, pluginAccessListUrl } from './usePluginAccessList';
import { useRequest } from '../api-client';
import { checkRemote, getLoadedPlugin, toAbsoluteUrl, type LoadedPlugin } from '../utilities/moduleFederation';
import { canHaveAccessList } from '../utilities/pluginAccess';
import type { Plugin, PluginAccessList } from '../types/plugins';

// Why a Plugin Connection was not added or enabled
export type ConnectionRefusal =
  | { reason: 'duplicate_url' }
  | { reason: 'load_failed' }
  | { reason: 'invalid'; missingFields: string[] }
  | { reason: 'duplicate_id'; pluginId: string; name: string }
  | { reason: 'access_unknown' };

export type NewConnection = Pick<Plugin, 'url' | 'enabled' | 'mustBeLoggedIn'>;

type Switch = 'enabled' | 'mustBeLoggedIn';

// A connection, and what its Plugin said about itself if it loaded in this tab
export type PluginConnectionRow = Plugin & { loaded?: LoadedPlugin };

type Checked = { refusal: ConnectionRefusal } | { pluginId: string; restricted: boolean };

// One change at a time: each save writes the whole list, so a second one would undo the first
type Pending = { url: string; field?: Switch; value?: boolean };

const EMPTY: Plugin[] = [];

const sameUrl = (a: string, b: string) => (toAbsoluteUrl(a) ?? a) === (toAbsoluteUrl(b) ?? b);

// Only the known fields are saved, so leftovers such as the old enableACL and acl drop out
const toStored = ({ url, enabled, mustBeLoggedIn }: Plugin): Plugin => ({ url, enabled, mustBeLoggedIn });

// The Plugin Connections, and the changes the Plugins page makes to them (CONTEXT.md, Plugin Connection)
export function usePluginConnections() {
  const { t } = useTranslation('admin');
  const { themeConfig, isLoadingThemeConfig, isThemeConfigError, savePlugins } = useTheme();
  // Plugins loaded at page load are recorded once this turns false
  const { isLoadingRemotes } = useRemotes();
  const { showNotification } = useNotifications();
  const queryClient = useQueryClient();
  const { request } = useRequest<PluginAccessList>();
  const [pending, setPending] = useState<Pending | null>(null);

  const stored = themeConfig.plugins ?? EMPTY;

  // A flipped switch shows as flipped until its save answers
  const connections: PluginConnectionRow[] = useMemo(
    () =>
      stored.map(connection => ({
        ...(pending?.field && pending.url === connection.url ? { ...connection, [pending.field]: pending.value } : connection),
        loaded: getLoadedPlugin(connection.url),
      })),
    // isLoadingRemotes, because the record fills outside React
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stored, pending, isLoadingRemotes],
  );

  const save = useCallback((list: Plugin[]) => savePlugins(list.map(toStored)), [savePlugins]);

  // A Restricted Plugin's connection requires login (ADR 0092). Reads the same cache entry as the table.
  // Null when the list can't be read: the caller then saves nothing, as login might be required.
  const readRestricted = useCallback(
    async (pluginId: string): Promise<boolean | null> => {
      if (!canHaveAccessList(pluginId)) return false;
      try {
        const list = await queryClient.fetchQuery({
          queryKey: pluginAccessListKey(pluginId),
          queryFn: () => request({ url: pluginAccessListUrl(pluginId), method: 'GET', showErrorNotification: false }),
        });
        return !!list?.restricted;
      } catch {
        return null;
      }
    },
    [queryClient, request],
  );

  const describeRefusal = useCallback(
    (refusal: ConnectionRefusal) =>
      t(`plugins.refusal.${refusal.reason}`, {
        missingFields: refusal.reason === 'invalid' ? refusal.missingFields.join(', ') : undefined,
        pluginId: refusal.reason === 'duplicate_id' ? refusal.pluginId : undefined,
        name: refusal.reason === 'duplicate_id' ? refusal.name : undefined,
      }),
    [t],
  );

  const notifySaved = useCallback(
    (change: 'added' | 'updated' | 'removed') =>
      showNotification({
        id: `pluginsSaved-${change}`,
        title: t(`plugins.notification.${change}`),
        message: t('plugins.notification.reload'),
        type: 'success',
      }),
    [showNotification, t],
  );

  // A request error has a status and a refused theme save has its own notification: both already reported
  const reportError = useCallback(
    (error: unknown) => {
      const status = (error as { status?: unknown } | null | undefined)?.status;
      if (typeof status === 'number' || isConfigSaveRefusal(error)) return;
      showNotification({
        id: 'pluginsUnexpectedError',
        title: t('plugins.notification.unexpected'),
        message: error instanceof Error ? error.message : String(error),
        type: 'error',
      });
    },
    [showNotification, t],
  );

  // Loads the Plugin, then refuses it if an enabled connection's Plugin already has its id, or if its access list can't be read
  const check = useCallback(
    async (url: string): Promise<Checked> => {
      const result = await checkRemote(url);
      if (result.status === 'failed') return { refusal: { reason: 'load_failed' } };
      if (result.status === 'invalid') return { refusal: { reason: 'invalid', missingFields: result.missingFields } };

      const { pluginId } = result.plugin;
      const others = stored.filter(connection => connection.enabled && !sameUrl(connection.url, url));
      // One not loaded in this tab yet runs on every page load anyway; one that still fails is skipped
      await Promise.all(others.filter(other => !getLoadedPlugin(other.url)).map(other => checkRemote(other.url).catch(() => undefined)));
      const taken = others.find(other => getLoadedPlugin(other.url)?.pluginId === pluginId);
      if (taken) return { refusal: { reason: 'duplicate_id', pluginId, name: getLoadedPlugin(taken.url)?.name || taken.url } };

      const restricted = await readRestricted(pluginId);
      if (restricted === null) return { refusal: { reason: 'access_unknown' } };
      return { pluginId, restricted };
    },
    [stored, readRestricted],
  );

  // Answers why it was refused, or null once saved. Throws when it fails, already reported.
  const add = useCallback(
    async ({ url, enabled, mustBeLoggedIn }: NewConnection): Promise<ConnectionRefusal | null> => {
      const trimmed = url.trim();
      if (stored.some(connection => sameUrl(connection.url, trimmed))) return { reason: 'duplicate_url' };

      setPending({ url: trimmed });
      try {
        let loginRequired = mustBeLoggedIn;
        // A disabled one is added unchecked: checking would run its code (CONTEXT.md, Plugin Connection)
        if (enabled) {
          const checked = await check(trimmed);
          if ('refusal' in checked) return checked.refusal;
          loginRequired ||= checked.restricted;
        }
        await save([...stored, { url: trimmed, enabled, mustBeLoggedIn: loginRequired }]);
        notifySaved('added');
        return null;
      } catch (error) {
        reportError(error);
        throw error;
      } finally {
        setPending(null);
      }
    },
    [stored, check, save, notifySaved, reportError],
  );

  // Turning a Plugin on checks that it loads first, as adding it enabled does. True once saved.
  const setSwitch = useCallback(
    async (url: string, field: Switch, value: boolean): Promise<boolean> => {
      if (pending) return false;
      setPending({ url, field, value });
      try {
        let changes: Partial<Plugin> = { [field]: value };
        if (field === 'enabled' && value) {
          const checked = await check(url);
          if ('refusal' in checked) {
            showNotification({
              id: `pluginNotEnabled-${url}`,
              title: t('plugins.notification.not_enabled'),
              message: describeRefusal(checked.refusal),
              type: 'error',
            });
            return false;
          }
          if (checked.restricted) changes = { ...changes, mustBeLoggedIn: true };
        }
        // Login stays required while the Plugin is Restricted, which needs its id: an enabled one not loaded in this
        // tab is loaded now, as it runs on every page load anyway. A disabled one is checked when it is enabled.
        if (field === 'mustBeLoggedIn' && !value) {
          const enabled = stored.some(connection => connection.url === url && connection.enabled);
          if (enabled && !getLoadedPlugin(url)) await checkRemote(url).catch(() => undefined);
          const pluginId = getLoadedPlugin(url)?.pluginId;
          const restricted = pluginId ? await readRestricted(pluginId) : enabled ? null : false;
          if (restricted === null) {
            showNotification({
              id: `pluginNotUpdated-${url}`,
              title: t('plugins.notification.not_updated'),
              message: describeRefusal({ reason: 'access_unknown' }),
              type: 'error',
            });
          }
          if (restricted !== false) return false;
        }

        await save(stored.map(connection => (connection.url === url ? { ...connection, ...changes } : connection)));
        notifySaved('updated');
        return true;
      } catch (error) {
        // The switch goes back
        reportError(error);
        return false;
      } finally {
        setPending(null);
      }
    },
    [pending, stored, check, readRestricted, save, notifySaved, showNotification, describeRefusal, reportError, t],
  );

  // Throws when it fails, already reported
  const remove = useCallback(
    async (url: string) => {
      setPending({ url });
      try {
        await save(stored.filter(connection => connection.url !== url));
        notifySaved('removed');
      } catch (error) {
        reportError(error);
        throw error;
      } finally {
        setPending(null);
      }
    },
    [stored, save, notifySaved, reportError],
  );

  return {
    connections,
    // Nothing can change until the stored list has loaded: a save would overwrite it with the defaults
    isLoading: isLoadingThemeConfig,
    isLoadError: isThemeConfigError,
    isBusy: pending !== null,
    add,
    setEnabled: (url: string, enabled: boolean) => setSwitch(url, 'enabled', enabled),
    setLoginRequired: (url: string, required: boolean) => setSwitch(url, 'mustBeLoggedIn', required),
    remove,
    describeRefusal,
  };
}
