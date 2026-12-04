import { useCallback, useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Dialog } from 'components/Dialog/Dialog';
import { FormMessage, TextArea, TextInput } from 'components/UI';
import { PRIVACY_POLICY_ROUTE } from 'configuration/routes';
import { withBasePath } from 'configuration/basePath';
import useTheme from 'hooks/useTheme';
import {
  MORE_DATA_LOCATION_MAX_LENGTH,
  MORE_DATA_REASON_MAX_LENGTH,
  MORE_DATA_REQUESTED_DATA_MAX_LENGTH,
} from 'hooks/useMoreDataUserRequestCreate';

import styles from './RequestDataDialog.module.scss';

export interface RequestDataFormValues {
  location: string;
  requestedData: string;
  reason: string;
}

type Field = keyof RequestDataFormValues;
type RequiredField = Exclude<Field, 'reason'>;
const REQUIRED_FIELDS: RequiredField[] = ['location', 'requestedData'];
// The reason's box also stops typing at its limit, but not every way of filling it
const MAX_LENGTHS: Record<Field, number> = {
  location: MORE_DATA_LOCATION_MAX_LENGTH,
  requestedData: MORE_DATA_REQUESTED_DATA_MAX_LENGTH,
  reason: MORE_DATA_REASON_MAX_LENGTH,
};
const FIELDS = Object.keys(MAX_LENGTHS) as Field[];

interface Props {
  // What the map already knows: the place searched for, and what is picked in its filters
  initialValues: Pick<RequestDataFormValues, RequiredField>;
  // While the map saves its filter, which the request names: the user can type, but not send yet
  isWaiting?: boolean;
  // While the request is being sent: it can't be sent again
  isSubmitting?: boolean;
  // Why the backend refused the last request. In the form, not in a toast, which the dialog would cover.
  sendError?: string;
  onClose: () => void;
  onSubmit: (values: RequestDataFormValues) => void;
}

// The "Request soil data" form (SP-6015): what data the user is missing and where
export function RequestDataDialog({ initialValues, isWaiting = false, isSubmitting = false, sendError, onClose, onSubmit }: Props) {
  const { t } = useTranslation('availability');
  const { themeConfig } = useTheme();
  const sendErrorRef = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState<RequestDataFormValues>(() => ({ ...initialValues, reason: '' }));

  const onFieldChange = useCallback((value: string, name?: string) => {
    setValues(previous => ({ ...previous, [name as keyof RequestDataFormValues]: value }));
  }, []);

  const isTooLong = (name: Field) => values[name].length > MAX_LENGTHS[name];
  const tooLongMessage = (name: Field) =>
    isTooLong(name) ? t('more_data_user_request.form.too_long', { max: MAX_LENGTHS[name] }) : undefined;
  const isComplete = REQUIRED_FIELDS.every(name => values[name].trim() !== '') && !FIELDS.some(name => isTooLong(name));

  // The form scrolls inside the dialog on a small screen, and the user may be anywhere in it
  useEffect(() => {
    if (sendError) sendErrorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [sendError]);

  const textInput = (name: RequiredField) => {
    const errorMessage = tooLongMessage(name);
    return {
      name,
      label: t(`more_data_user_request.form.fields.${name}`),
      value: values[name],
      isRequired: true,
      isError: errorMessage !== undefined,
      errorMessage,
      onChange: onFieldChange,
    };
  };

  return (
    <Dialog
      visible
      header={t('more_data_user_request.form.title')}
      className={styles.RequestDataDialog}
      contentClassName={styles.Content}
      secondaryText={t('more_data_user_request.form.cancel')}
      primaryText={t('more_data_user_request.form.submit')}
      isLoading={isSubmitting}
      isPrimaryDisabled={!isComplete || isWaiting}
      onPrimary={() => onSubmit(values)}
      onSecondary={onClose}
      onClose={onClose}
    >
      <p className={styles.Text}>{t('more_data_user_request.form.text')}</p>
      <TextInput {...textInput('location')} />
      <TextInput {...textInput('requestedData')} />
      <TextArea
        name="reason"
        label={t('more_data_user_request.form.fields.reason')}
        value={values.reason}
        textareaClassName={styles.TextArea}
        placeholder={t('more_data_user_request.form.reason_placeholder')}
        rows={5}
        maxLength={MORE_DATA_REASON_MAX_LENGTH}
        isError={isTooLong('reason')}
        errorMessage={tooLongMessage('reason')}
        showCounter
        symbolsLeftText={t('more_data_user_request.form.symbols_left')}
        onChange={onFieldChange}
      />
      {!!themeConfig.privacyPolicyHtml && (
        <p className={styles.Privacy}>
          <Trans
            t={t}
            i18nKey="more_data_user_request.form.privacy"
            components={{ a: <a href={withBasePath(PRIVACY_POLICY_ROUTE)} rel="noopener noreferrer" target="_blank" /> }}
          />
        </p>
      )}
      {!!sendError && (
        <div ref={sendErrorRef}>
          <FormMessage type="error" withBackground message={sendError} />
        </div>
      )}
    </Dialog>
  );
}
