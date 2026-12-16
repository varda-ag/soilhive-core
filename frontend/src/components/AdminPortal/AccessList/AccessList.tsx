import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import WarningIcon from 'assets/icons/small-warning-icon.svg?react';
import UserAddIcon from 'assets/icons/user-add-icon.svg?react';
import TrashIcon from 'assets/icons/trash-icon.svg?react';
import { Dialog } from 'components/Dialog/Dialog';
import { Table } from 'components/Table/Table';
import { Button, TextInput } from 'components/UI';
import type { AccessEmail, AccessListState } from 'hooks/useAccessEmails';
import type { TableColumn } from 'types/components';
import { isValidEmail } from 'utilities/validation';

import styles from './AccessList.module.scss';

interface Props {
  title: string;
  access: AccessListState;
  // Without it the list can't name anyone, so the form is disabled and a warning says why
  isEmailBasedAuth: boolean;
  removeDialog: { title: string; message: string };
  // Shown under the table
  children?: ReactNode;
}

// The emails that may use a Dataset or a Plugin, edited before the page saves them
export function AccessList({ title, access, isEmailBasedAuth, removeDialog, children }: Props) {
  const { t } = useTranslation('admin');
  const formId = useId();
  const { emailInput, emailError, accessEmails, emailToDelete } = access;

  const columns: TableColumn<AccessEmail>[] = [
    {
      name: t('access_list.table_column_email'),
      value: 'email',
      sortable: true,
      bodyTemplate: row => <span className={styles.EmailCell}>{row.email}</span>,
    },
    {
      name: '',
      value: 'email',
      bodyTemplate: row => (
        <div className={styles.TrashCell}>
          <Button
            type="custom"
            className={styles.TrashButton}
            isIconOnly
            isDisabled={!isEmailBasedAuth}
            ariaLabel={t('access_list.remove_aria', { email: row.email })}
            onClick={() => access.handleRequestRemoveEmail(row.email)}
          >
            <TrashIcon />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className={styles.AccessSection}>
      <div className={styles.AccessSectionHeader}>
        <UserAddIcon className={styles.AccessSectionIcon} />
        <h4 className={styles.AccessSectionTitle}>{title}</h4>
      </div>
      {!isEmailBasedAuth && (
        <div className={styles.AccessWarning} data-testid="email-claim-warning">
          <WarningIcon className={styles.AccessWarningIcon} />
          <span>{t('access_list.email_unavailable_warning')}</span>
        </div>
      )}
      <form
        id={formId}
        className={styles.EmailInputRow}
        onSubmit={e => {
          e.preventDefault();
          access.handleAddEmail();
        }}
      >
        <TextInput
          className={styles.EmailInput}
          label={t('access_list.email_label')}
          placeholder={t('access_list.email_placeholder')}
          value={emailInput}
          isError={!!emailError}
          errorMessage={emailError}
          isDisabled={!isEmailBasedAuth}
          onChange={access.handleEmailChange}
          onBlur={access.handleEmailBlur}
        />
        <Button
          className={styles.EmailAddButton}
          type="primary"
          size="small"
          form={formId}
          isDisabled={!isEmailBasedAuth || !isValidEmail(emailInput)}
        >
          {t('access_list.add_button')}
        </Button>
      </form>
      <Table<AccessEmail> value={accessEmails} columns={columns} scrollHeight="auto" dataKey="email" />
      {children}

      <Dialog
        visible={emailToDelete !== null}
        header={removeDialog.title}
        secondaryText={t('access_list.remove_dialog.cancel')}
        primaryText={t('access_list.remove_dialog.confirm')}
        className={styles.RemoveDialog}
        onPrimary={access.handleConfirmRemoveEmail}
        onSecondary={access.handleCancelRemoveEmail}
      >
        <div className={styles.RemoveDialogContent}>
          <TrashIcon className={styles.RemoveDialogIcon} />
          <p className={styles.RemoveDialogMessage}>{removeDialog.message}</p>
        </div>
      </Dialog>
    </div>
  );
}
