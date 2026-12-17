import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';

import FaceIdIconSelected from 'assets/icons/face-id-icon-selected.svg?react';
import FaceIdIconDeselected from 'assets/icons/face-id-icon-deselected.svg?react';
import LockCircleIconSelected from 'assets/icons/lock-circle-icon-selected.svg?react';
import LockCircleIconDeselected from 'assets/icons/lock-circle-icon-deselected.svg?react';
import LockIcon from 'assets/icons/lock-icon.svg?react';
import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Dialog } from 'components/Dialog/Dialog';
import { Button, Loader } from 'components/UI';
import { AccessList } from 'components/AdminPortal/AccessList/AccessList';
import { RadioCard, RadioCards } from 'components/AdminPortal/RadioCard/RadioCard';
import { useAuthContext } from '../../../auth/AuthContextProvider';
import { ADMIN_PATHS } from 'configuration/admin';
import { useAccessEmails } from 'hooks/useAccessEmails';
import useNotifications from 'hooks/useNotifications';
import useRemotes from 'hooks/useRemotes';
import { usePluginConnections } from 'hooks/usePluginConnections';
import { pluginAccessListKey, usePluginAccessList, usePluginAccessListMutation } from 'hooks/usePluginAccessList';
import type { ConfigEntitlementCapability } from 'types/backend';
import { accessUnavailableReason, canHaveAccessList } from 'utilities/pluginAccess';

import styles from './PluginAccessPage.module.scss';

const READ: ConfigEntitlementCapability[] = ['read'];

// Restricts a Plugin to a list of emails, or opens it (ADR 0092). Nothing is saved until Save, as on a Dataset's settings page.
export function PluginAccessPage() {
  const { t } = useTranslation('admin');
  const { pluginId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showNotification } = useNotifications();
  const { isEmailBasedAuth } = useAuthContext();
  const { isLoadingRemotes } = useRemotes();
  const { connections, isLoading: isLoadingConnections, isBusy, setLoginRequired } = usePluginConnections();

  // Only a loaded Plugin's id is known (CONTEXT.md, Restricted). A disabled duplicate may have loaded too.
  const matching = connections.filter(({ loaded }) => loaded?.pluginId === pluginId);
  const row = matching.find(({ enabled }) => enabled) ?? matching[0];
  const readsList = !!row && canHaveAccessList(pluginId);
  const { data: list, isLoading: isLoadingList, refetch } = usePluginAccessList(readsList ? pluginId : undefined);
  const mutation = usePluginAccessListMutation(pluginId);
  const access = useAccessEmails(READ);
  const { setAccessEmails } = access;
  const [restricted, setRestricted] = useState(false);
  const [isOpenConfirmVisible, setIsOpenConfirmVisible] = useState(false);

  useEffect(() => {
    if (!list) return;
    setRestricted(list.restricted);
    setAccessEmails(list.emails.map(email => ({ email, capabilities: [...READ] })));
  }, [list, setAccessEmails]);

  const backToPlugins = () => navigate(ADMIN_PATHS.PLUGINS);

  const save = async () => {
    try {
      // Login is saved first, so if the list then fails to save, the connection is only stricter than needed
      if (restricted && row && !row.mustBeLoggedIn && !(await setLoginRequired(row.url, true))) return;
      const emails = restricted ? access.accessEmails.map(({ email }) => email) : [];
      const saved = await mutation.mutateAsync({ restricted, emails });
      queryClient.setQueryData(pluginAccessListKey(pluginId), saved);
      void queryClient.invalidateQueries({ queryKey: ['plugin-access', pluginId] });
      showNotification({
        id: 'pluginAccessSaved',
        title: t('plugin_access.notification.saved'),
        message: t('plugin_access.notification.saved_message'),
        type: 'success',
      });
      backToPlugins();
    } catch (error) {
      // The request already showed its own error
      if (typeof (error as { status?: unknown } | null)?.status === 'number') return;
      showNotification({
        id: 'pluginAccessUnexpectedError',
        title: t('plugins.notification.unexpected'),
        message: error instanceof Error ? error.message : String(error),
        type: 'error',
      });
    }
  };

  const onSave = () => {
    // Without the saved list, Open could not be confirmed
    if (!list) return;
    // Opening removes the list (CONTEXT.md, Restricted)
    if (!restricted && list.restricted && list.emails.length > 0) {
      setIsOpenConfirmVisible(true);
      return;
    }
    void save();
  };

  if (isLoadingConnections || isLoadingRemotes || (readsList && isLoadingList)) {
    return (
      <div className={styles.Loading} data-testid="sh-plugin-access-loading">
        <Loader transparent />
      </div>
    );
  }

  // Showing it Open would let Save remove the list
  const listFailed = readsList && !list;
  // The row is found by its loaded pluginId, so the reason is never enable_first here
  const reason = accessUnavailableReason(row, list);
  const name = row?.loaded?.name || pluginId;
  const isSaving = mutation.isPending || isBusy;

  return (
    <div className={styles.PluginAccessPage}>
      <div className={styles.Wrapper}>
        <div className={styles.Header}>
          <h2 className={styles.PageTitle}>{t('plugin_access.title')}</h2>
          <div className={styles.Separator} />
          <span className={styles.PluginName}>{name}</span>
        </div>

        <hr className={styles.Divider} />

        {listFailed ? (
          <div className={styles.Unavailable} role="alert" data-testid="sh-plugin-access-load-error">
            <p className={styles.UnavailableTitle}>{t('plugin_access.load_error.title')}</p>
            <p>{t('plugin_access.load_error.message')}</p>
          </div>
        ) : reason ? (
          <div className={styles.Unavailable} role="alert" data-testid="sh-plugin-access-unavailable">
            <p className={styles.UnavailableTitle}>{t('plugin_access.unavailable_title')}</p>
            <p>{t(`plugin_access.unavailable.${reason}`)}</p>
            <Link to={ADMIN_PATHS.PLUGINS}>{t('plugin_access.back')}</Link>
          </div>
        ) : (
          <div className={styles.Section}>
            <div className={styles.SectionHeader}>
              <LockIcon className={styles.SectionIcon} />
              <h3 className={styles.SectionTitle}>{t('plugin_access.list_title')}</h3>
            </div>

            <RadioCards>
              <RadioCard
                selected={!restricted}
                title={t('plugin_access.open.title')}
                description={t('plugin_access.open.description')}
                SelectedIcon={FaceIdIconSelected}
                DeselectedIcon={FaceIdIconDeselected}
                onSelect={() => setRestricted(false)}
              />
              <RadioCard
                selected={restricted}
                title={t('plugin_access.restricted.title')}
                description={t('plugin_access.restricted.description')}
                SelectedIcon={LockCircleIconSelected}
                DeselectedIcon={LockCircleIconDeselected}
                onSelect={() => setRestricted(true)}
              />
            </RadioCards>

            {restricted && (
              <AccessList
                title={t('plugin_access.list_title')}
                access={access}
                isEmailBasedAuth={isEmailBasedAuth}
                removeDialog={{ title: t('plugin_access.remove_dialog.title'), message: t('plugin_access.remove_dialog.message') }}
              />
            )}
          </div>
        )}
      </div>

      <div className={styles.Actions}>
        <Button type="secondary" onClick={backToPlugins}>
          {t('plugin_access.actions.cancel')}
        </Button>
        {listFailed ? (
          <Button type="primary" onClick={() => void refetch()}>
            {t('plugin_access.actions.retry')}
          </Button>
        ) : (
          !reason && (
            <Button type="primary" isDisabled={isSaving} onClick={onSave}>
              {t('plugin_access.actions.save')}
            </Button>
          )
        )}
      </div>

      <Dialog
        visible={isOpenConfirmVisible}
        header={t('plugin_access.open_dialog.title')}
        secondaryText={t('plugin_access.open_dialog.cancel')}
        primaryText={t('plugin_access.open_dialog.confirm')}
        className={styles.OpenDialog}
        onPrimary={() => {
          setIsOpenConfirmVisible(false);
          void save();
        }}
        onSecondary={() => setIsOpenConfirmVisible(false)}
        onClose={() => setIsOpenConfirmVisible(false)}
      >
        <div className={styles.OpenDialogContent}>
          <TrashIcon className={styles.OpenDialogIcon} />
          <p className={styles.OpenDialogMessage}>{t('plugin_access.open_dialog.message', { count: list?.emails.length ?? 0 })}</p>
        </div>
      </Dialog>
    </div>
  );
}
