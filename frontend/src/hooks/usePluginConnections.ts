import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import useTheme from './useTheme';
import useRemotes from './useRemotes';
import useNotifications from './useNotifications';
import { checkRemote, toAbsoluteUrl } from '../utilities/moduleFederation';
import type { Plugin, RemotePlugin } from '../types/plugins';

// Why a Plugin Connection was not added or enabled
export type ConnectionRefusal =
  | { reason: 'duplicate_url' }
  | { reason: 'load_failed' }
  | { reason: 'invalid'; missingFields: string[] }
  | { reason: 'duplicate_id'; pluginId: string; name: string };

export type NewConnection = Pick<Plugin, 'url' | 'enabled' | 'mustBeLoggedIn'>;

type Switch = 'enabled' | 'mustBeLoggedIn';

// One change at a time: each save writes the whole list, so a second one would undo the first
type Pending = { url: string; field?: Switch; value?: boolean };

const EMPTY: Plugin[] = [];

const sameUrl = (a: string, b: string) => (toAbsoluteUrl(a) ?? a) === (toAbsoluteUrl(b) ?? b);

// The Plugin Connections, and the changes the Plugins page makes to them (CONTEXT.md, Plugin Connection)
export function usePluginConnections() {
  const { t } = useTranslation('admin');
  const { themeConfig, savePlugins } = useTheme();
  const { plugins: loadedPlugins } = useRemotes();
  const { showNotification } = useNotifications();
  const [pending, setPending] = useState<Pending | null>(null);
  // The Plugins checked on this page, by absolute url: their ids are not in useRemotes
  const checkedRef = useRef(new Map<string, RemotePlugin>());

  const stored = themeConfig.plugins ?? EMPTY;

  // A flipped switch shows as flipped until its save answers
  const connections = useMemo(
    () =>
      stored.map(connection =>
        pending?.field && pending.url === connection.url ? { ...connection, [pending.field]: pending.value } : connection,
      ),
    [stored, pending],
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

  // Loads the Plugin, then refuses it if an enabled connection's Plugin already has its id
  const check = useCallback(
    async (url: string): Promise<ConnectionRefusal | null> => {
      const result = await checkRemote(url);
      if (result.status === 'failed') return { reason: 'load_failed' };
      if (result.status === 'invalid') return { reason: 'invalid', missingFields: result.missingFields };

      const { plugin } = result;
      checkedRef.current.set(toAbsoluteUrl(url) ?? url, plugin);
      const knownPlugin = (other: string) => {
        const absolute = toAbsoluteUrl(other) ?? other;
        return checkedRef.current.get(absolute) ?? loadedPlugins.find(loaded => loaded.remoteUrl === absolute);
      };
      const taken = stored
        .filter(connection => connection.enabled && !sameUrl(connection.url, url))
        .map(connection => knownPlugin(connection.url))
        .find(other => other?.pluginId === plugin.pluginId);
      return taken ? { reason: 'duplicate_id', pluginId: plugin.pluginId, name: taken.name } : null;
    },
    [stored, loadedPlugins],
  );

  // Answers why it was refused, or null once saved. Throws when the save fails, already reported by the request.
  const add = useCallback(
    async ({ url, enabled, mustBeLoggedIn }: NewConnection): Promise<ConnectionRefusal | null> => {
      const trimmed = url.trim();
      if (stored.some(connection => sameUrl(connection.url, trimmed))) return { reason: 'duplicate_url' };

      setPending({ url: trimmed });
      try {
        const refusal = await check(trimmed);
        if (refusal) return refusal;
        await savePlugins([...stored, { url: trimmed, enabled, mustBeLoggedIn, enableACL: false, acl: [] }]);
        notifySaved('added');
        return null;
      } finally {
        setPending(null);
      }
    },
    [stored, check, savePlugins, notifySaved],
  );

  // Turning a Plugin on checks that it loads first, as adding it does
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
        await savePlugins(stored.map(connection => (connection.url === url ? { ...connection, [field]: value } : connection)));
        notifySaved('updated');
      } catch {
        // Already reported: the failed request shows its own error notification, and the switch goes back
      } finally {
        setPending(null);
      }
    },
    [pending, stored, check, savePlugins, notifySaved, showNotification, describeRefusal, t],
  );

  // Throws when the save fails, already reported by the request
  const remove = useCallback(
    async (url: string) => {
      setPending({ url });
      try {
        await savePlugins(stored.filter(connection => connection.url !== url));
        notifySaved('removed');
      } finally {
        setPending(null);
      }
    },
    [stored, savePlugins, notifySaved],
  );

  return {
    connections,
    isBusy: pending !== null,
    add,
    setEnabled: (url: string, enabled: boolean) => setSwitch(url, 'enabled', enabled),
    setLoginRequired: (url: string, required: boolean) => setSwitch(url, 'mustBeLoggedIn', required),
    remove,
    describeRefusal,
  };
}
