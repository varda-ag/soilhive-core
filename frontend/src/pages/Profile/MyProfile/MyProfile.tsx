import { useTranslation } from 'react-i18next';

import EditIcon from 'assets/icons/edit-icon.svg?react';
import { Button, TextInput } from 'components/UI';
import { IDP_LINK_CHANGE_PASSWORD, IDP_LINK_DELETE_ACCOUNT, IDP_LINK_EDIT_PERSONAL_DATA } from 'utilities/environmentVariables';
import { useAuthContext } from '../../../auth/AuthContextProvider';

import styles from './MyProfile.module.scss';

// The signed-in user's own data, as their sign-in gives it (SP-6202). Read only: they change it at the
// identity provider, through the links a deployment may set (SP-6243). A value the sign-in lacks is
// left empty, with no example to type over.
export function MyProfile() {
  const { t } = useTranslation('profile');
  const { user, openAccountPage } = useAuthContext();
  const profile = user?.profile;

  // None without a sign-in at an identity provider, or when the deployment does not set the link
  const opener = (link?: string) => (openAccountPage && link ? () => openAccountPage(link) : undefined);
  const editPersonalData = opener(IDP_LINK_EDIT_PERSONAL_DATA);
  const changePassword = opener(IDP_LINK_CHANGE_PASSWORD);
  const deleteAccount = opener(IDP_LINK_DELETE_ACCOUNT);

  const field = (name: 'name' | 'surname' | 'company' | 'email', value?: string, type?: 'text' | 'email') => (
    <TextInput
      name={name}
      type={type}
      size="medium"
      label={t(`my_profile.personal_data.${name}`)}
      value={value?.trim() ?? ''}
      inputClassName={styles.Field}
      isReadOnly
    />
  );

  return (
    <div className={styles.MyProfile}>
      <section className={styles.Card}>
        <div className={styles.Header}>
          <h1 className={styles.Title}>{t('my_profile.personal_data.title')}</h1>
          {editPersonalData && (
            <button
              type="button"
              className={styles.EditButton}
              aria-label={t('my_profile.personal_data.edit')}
              title={t('my_profile.personal_data.edit')}
              onClick={editPersonalData}
            >
              <EditIcon aria-hidden />
            </button>
          )}
        </div>
        <div className={styles.Fields}>
          {field('name', profile?.given_name)}
          {field('surname', profile?.family_name)}
          {field('company', profile?.user_organisation)}
          {field('email', profile?.email, 'email')}
        </div>
        {(changePassword || deleteAccount) && (
          <div className={styles.Links}>
            {changePassword && (
              <Button type="tertiary" onClick={changePassword}>
                {t('my_profile.sign_in_account.change_password')}
              </Button>
            )}
            {deleteAccount && (
              <Button type="tertiary" isDanger onClick={deleteAccount}>
                {t('my_profile.sign_in_account.delete_account')}
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
