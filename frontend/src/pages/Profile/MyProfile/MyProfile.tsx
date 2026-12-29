import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import PencilIcon from 'assets/icons/pencil-icon.svg?react';
import { Button, TextInput } from 'components/UI';
import { IDP_LINK_CHANGE_PASSWORD, IDP_LINK_DELETE_ACCOUNT, IDP_LINK_EDIT_PERSONAL_DATA } from 'utilities/environmentVariables';
import { useAuthContext } from '../../../auth/AuthContextProvider';
import { refreshAccessToken } from '../../../auth/tokenRefresher';

import styles from './MyProfile.module.scss';

// The signed-in user's own data, as their sign-in gives it (SP-6202). Read only: they change it at the
// identity provider, through the links a deployment may set (SP-6243). A value the sign-in lacks is
// left empty, with no example to type over.
export function MyProfile() {
  const { t } = useTranslation('profile');
  const { user } = useAuthContext();
  const profile = user?.profile;

  // The edit page sends the person back here, and only a renewed sign-in has the new values
  useEffect(() => {
    if (IDP_LINK_EDIT_PERSONAL_DATA) void refreshAccessToken();
  }, []);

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
          {IDP_LINK_EDIT_PERSONAL_DATA && (
            <Button
              href={IDP_LINK_EDIT_PERSONAL_DATA}
              isSameTab
              type="tertiary"
              size="tiny"
              isIconOnly
              className={styles.EditLink}
              ariaLabel={t('my_profile.personal_data.edit')}
              title={t('my_profile.personal_data.edit')}
            >
              <PencilIcon aria-hidden />
            </Button>
          )}
        </div>
        <div className={styles.Fields}>
          {field('name', profile?.given_name)}
          {field('surname', profile?.family_name)}
          {field('company', profile?.user_organisation)}
          {field('email', profile?.email, 'email')}
        </div>
        {(IDP_LINK_CHANGE_PASSWORD || IDP_LINK_DELETE_ACCOUNT) && (
          <div className={styles.Links}>
            {IDP_LINK_CHANGE_PASSWORD && (
              <Button href={IDP_LINK_CHANGE_PASSWORD} isSameTab type="tertiary">
                {t('my_profile.sign_in_account.change_password')}
              </Button>
            )}
            {IDP_LINK_DELETE_ACCOUNT && (
              <Button href={IDP_LINK_DELETE_ACCOUNT} isSameTab type="tertiary" isDanger>
                {t('my_profile.sign_in_account.delete_account')}
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
