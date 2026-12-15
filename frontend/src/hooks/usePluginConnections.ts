import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import useTheme from './useTheme';
import useRemotes from './useRemotes';
import useNotifications from './useNotifications';
import { isConfigSaveRefusal } from './useConfig';
import { checkRemote, getLoadedPlugin, toAbsoluteUrl, type LoadedPlugin } from '../utilities/moduleFederation';
import type { Plugin } from '../types/plugins';

// Why a Plugin Connection was not added or enabled
export type ConnectionRefusal =
  | { reason: 'duplicate_url' }
  | { reason: 'load_failed' }
  | { reason: 'invalid'; missingFields: string[] }
  | { reason: 'duplicate_id'; pluginId: string; name: string };

export type NewConnection = Pick<Plugin, 'url' | 'enabled' | 'mustBeLoggedIn'>;

type Switch = 'enabled' | 'mustBeLoggedIn';

// A connection, and what its Plugin said about itself if it loaded in this tab
export type PluginConnectionRow = Plugin & { loaded?: LoadedPlugin };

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

  // Loads the Plugin, then refuses it if an enabled connection's Plugin already has its id
  const check = useCallback(
    async (url: string): Promise<ConnectionRefusal | null> => {
      const result = await checkRemote(url);
      if (result.status === 'failed') return { reason: 'load_failed' };
      if (result.status === 'invalid') return { reason: 'invalid', missingFields: result.missingFields };

      const { plugin } = result;
      const others = stored.filter(connection => connection.enabled && !sameUrl(connection.url, url));
      // One not loaded in this tab yet runs on every page load anyway; one that still fails is skipped
      await Promise.all(others.filter(other => !getLoadedPlugin(other.url)).map(other => checkRemote(other.url).catch(() => undefined)));
      const taken = others.find(other => getLoadedPlugin(other.url)?.pluginId === plugin.pluginId);
      if (!taken) return null;
      return { reason: 'duplicate_id', pluginId: plugin.pluginId, name: getLoadedPlugin(taken.url)?.name || taken.url };
    },
    [stored],
  );

  // Answers why it was refused, or null once saved. Throws when it fails, already reported.
  const add = useCallback(
    async ({ url, enabled, mustBeLoggedIn }: NewConnection): Promise<ConnectionRefusal | null> => {
      const trimmed = url.trim();
      if (stored.some(connection => sameUrl(connection.url, trimmed))) return { reason: 'duplicate_url' };

      setPending({ url: trimmed });
      try {
        // A disabled one is added unchecked: checking would run its code (CONTEXT.md, Plugin Connection)
        if (enabled) {
          const refusal = await check(trimmed);
          if (refusal) return refusal;
        }
        await save([...stored, { url: trimmed, enabled, mustBeLoggedIn }]);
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

  // Turning a Plugin on checks that it loads first, as adding it enabled does
  const setSwitch = useCallback(
    async (url: string, field: Switch, value: boolean) => {
      if (pending) return;
      setPending({ url, field, value });
      try {
        if (field === 'enabled' && value) {
          const refusal = await check(url);
          if (refusal) {
            showNotification({
              id: `pluginNotEnabled-${url}`,
              title: t('plugins.notification.not_enabled'),
              message: describeRefusal(refusal),
              type: 'error',
            });
            return;
          }
        }
        await save(stored.map(connection => (connection.url === url ? { ...connection, [field]: value } : connection)));
        notifySaved('updated');
      } catch (error) {
        // The switch goes back
        reportError(error);
      } finally {
        setPending(null);
      }
    },
    [pending, stored, check, save, notifySaved, showNotification, describeRefusal, reportError, t],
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
