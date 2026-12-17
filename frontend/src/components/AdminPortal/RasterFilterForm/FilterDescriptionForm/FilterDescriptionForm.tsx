import { useTranslation } from 'react-i18next';
import InfoIcon from 'assets/icons/small-info-icon.svg?react';

import { TextArea, TextInput } from 'components/UI';
import { FILTER_DESCRIPTION_MAX_LENGTH, type FilterFormData } from 'hooks/useFilterForm';

import styles from './FilterDescriptionForm.module.scss';

interface Props {
  formData: FilterFormData;
  onChange: (field: keyof FilterFormData, value: string) => void;
}

export function FilterDescriptionForm({ formData, onChange }: Props) {
  const { t } = useTranslation('admin');
  const { t: tCommon } = useTranslation('common');

  return (
    <div className={styles.FilterDescriptionForm}>
      <TextInput
        className={styles.NameInput}
        label={t('createFilter.description_section.name')}
        name="name"
        placeholder={t('createFilter.description_section.name_placeholder')}
        value={formData.name}
        isRequired
        onChange={value => onChange('name', value)}
      />

      <div className={styles.DescriptionField}>
        <TextArea
          textareaClassName={styles.DescriptionTextArea}
          label={t('createFilter.description_section.description')}
          name="description"
          placeholder={t('createFilter.description_section.description_placeholder')}
          value={formData.description}
          isRequired
          maxLength={FILTER_DESCRIPTION_MAX_LENGTH}
          showCounter
          symbolsText={tCommon('symbols')}
          symbolsLeftText={tCommon('symbols_left')}
          rows={6}
          onChange={value => onChange('description', value)}
        />
        {/* The filter panel's info card shows these tags in bold, though the box is plain text */}
        <div className={styles.Hint}>
          <InfoIcon aria-hidden="true" />
          {t('createFilter.description_section.bold_hint')}
        </div>
      </div>
    </div>
  );
}
