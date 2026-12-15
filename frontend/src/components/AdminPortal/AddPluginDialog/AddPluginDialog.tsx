import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Dialog } from 'components/Dialog/Dialog';
import { FormMessage, TextInput, ToggleButton } from 'components/UI';
import type { ConnectionRefusal, NewConnection } from 'hooks/usePluginConnections';

import styles from './AddPluginDialog.module.scss';

interface Props {
  // Answers why the Plugin was refused, or null once it is saved
  onAdd: (connection: NewConnection) => Promise<ConnectionRefusal | null>;
  describeRefusal: (refusal: ConnectionRefusal) => string;
  onClose: () => void;
}

function SwitchRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const descriptionId = useId();

  return (
    <div className={styles.SwitchRow}>
      <div className={styles.SwitchText}>
        <p className={styles.SwitchLabel}>{label}</p>
        <p id={descriptionId} className={styles.SwitchDescription}>
          {description}
        </p>
      </div>
      <ToggleButton checked={checked} ariaLabel={label} ariaDescribedBy={descriptionId} onChange={onChange} />
    </div>
  );
}

// Saves a new Plugin Connection, enabled only once its Plugin loads from the URL; otherwise says why under the field
export function AddPluginDialog({ onAdd, describeRefusal, onClose }: Props) {
  const { t } = useTranslation('admin');
  const [url, setUrl] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [mustBeLoggedIn, setMustBeLoggedIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const onSave = async () => {
    setIsSaving(true);
    try {
      const refusal = await onAdd({ url, enabled, mustBeLoggedIn });
      if (refusal) {
        setError(describeRefusal(refusal));
        return;
      }
      onClose();
    } catch {
      // Already reported by usePluginConnections, and the dialog stays open
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog
      visible
      header={t('plugins.add_dialog.title')}
      className={styles.AddPluginDialog}
      contentClassName={styles.Content}
      secondaryText={t('plugins.add_dialog.cancel')}
      primaryText={t('plugins.add_dialog.save')}
      isLoading={isSaving}
      isPrimaryDisabled={!url.trim()}
      onPrimary={() => void onSave()}
      onSecondary={onClose}
      onClose={onClose}
    >
      <TextInput
        name="url"
        label={t('plugins.add_dialog.url_label')}
        placeholder={t('plugins.add_dialog.url_placeholder')}
        helperMessage={t('plugins.add_dialog.url_hint')}
        value={url}
        isError={!!error}
        errorMessage={error ?? undefined}
        onChange={value => {
          setUrl(value);
          setError(null);
        }}
      />
      <FormMessage type="warning" withBackground message={t('plugins.add_dialog.trust_warning')} />
      <div className={styles.Switches}>
        <SwitchRow
          label={t('plugins.add_dialog.enabled_label')}
          description={t('plugins.add_dialog.enabled_description')}
          checked={enabled}
          onChange={setEnabled}
        />
        <SwitchRow
          label={t('plugins.add_dialog.login_required_label')}
          description={t('plugins.add_dialog.login_required_description')}
          checked={mustBeLoggedIn}
          onChange={setMustBeLoggedIn}
        />
      </div>
    </Dialog>
  );
}
