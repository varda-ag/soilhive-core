import { useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import PlusIcon from 'assets/icons/small-plus-icon.svg?react';
import PlugIcon from 'assets/icons/plug-icon.svg?react';
import { Button, Loader } from 'components/UI';
import { AddPluginDialog } from 'components/AdminPortal/AddPluginDialog/AddPluginDialog';
import { PluginsTable } from 'components/AdminPortal/PluginsTable/PluginsTable';
import { RemovePluginDialog } from 'components/AdminPortal/RemovePluginDialog/RemovePluginDialog';
import { pluginAccessPath } from 'configuration/admin';
import { usePluginConnections } from 'hooks/usePluginConnections';
import { usePluginAccessLists } from 'hooks/usePluginAccessList';
import { canHaveAccessList } from 'utilities/pluginAccess';

import styles from './Plugins.module.scss';

const PLUGINS_DOCS_URL = 'https://github.com/varda-ag/soilhive-core/blob/main/docs/plugins.md';

// The Plugin Connections of this deployment. Changes take effect on the next page load: remotes load once.
export function Plugins() {
  const { t } = useTranslation('admin');
  const { connections, isLoading, isLoadError, isBusy, add, setEnabled, setLoginRequired, remove, describeRefusal } =
    usePluginConnections();
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [urlToRemove, setUrlToRemove] = useState<string | null>(null);
  const navigate = useNavigate();

  // Only a loaded Plugin's id is known (CONTEXT.md, Restricted)
  const pluginIds = useMemo(
    () => [...new Set(connections.flatMap(({ loaded }) => (loaded && canHaveAccessList(loaded.pluginId) ? [loaded.pluginId] : [])))],
    [connections],
  );
  const accessLists = usePluginAccessLists(pluginIds);

  const onRemoveConfirm = async () => {
    if (!urlToRemove) return;
    try {
      await remove(urlToRemove);
      setUrlToRemove(null);
    } catch {
      // Already reported by usePluginConnections, and the dialog stays open
    }
  };

  return (
    <div className={styles.Plugins}>
      <section className={styles.Section}>
        <div className={styles.Header}>
          <div>
            <h2 className={styles.Title}>{t('plugins.title')}</h2>
            <p className={styles.Description}>
              <Trans
                t={t}
                i18nKey="plugins.description"
                components={{ a: <a href={PLUGINS_DOCS_URL} target="_blank" rel="noopener noreferrer" /> }}
              />
            </p>
            <p className={styles.Description}>{t('plugins.reload_note')}</p>
          </div>
          <Button isDisabled={isBusy || isLoading || isLoadError} onClick={() => setIsAddOpen(true)}>
            <PlusIcon /> {t('plugins.add_button')}
          </Button>
        </div>

        {isLoading ? (
          <div className={styles.Loading} data-testid="sh-plugins-loading">
            <Loader transparent />
          </div>
        ) : isLoadError ? (
          <div className={styles.Empty} role="alert" data-testid="sh-plugins-load-error">
            <p className={styles.EmptyTitle}>{t('plugins.load_error.title')}</p>
            <p className={styles.EmptyMessage}>{t('plugins.load_error.message')}</p>
          </div>
        ) : connections.length > 0 ? (
          <PluginsTable
            connections={connections}
            accessLists={accessLists}
            isBusy={isBusy}
            onSetEnabled={(url, enabled) => void setEnabled(url, enabled)}
            onSetLoginRequired={(url, required) => void setLoginRequired(url, required)}
            onManageAccess={pluginId => navigate(pluginAccessPath(pluginId))}
            onRemove={setUrlToRemove}
          />
        ) : (
          <div className={styles.Empty} data-testid="sh-plugins-empty">
            <PlugIcon className={styles.EmptyIcon} aria-hidden="true" />
            <p className={styles.EmptyTitle}>{t('plugins.empty.title')}</p>
            <p className={styles.EmptyMessage}>{t('plugins.empty.message')}</p>
          </div>
        )}
      </section>

      {isAddOpen && <AddPluginDialog onAdd={add} describeRefusal={describeRefusal} onClose={() => setIsAddOpen(false)} />}
      {urlToRemove && (
        <RemovePluginDialog
          url={urlToRemove}
          isRemoving={isBusy}
          onConfirm={() => void onRemoveConfirm()}
          onCancel={() => setUrlToRemove(null)}
        />
      )}
    </div>
  );
}
