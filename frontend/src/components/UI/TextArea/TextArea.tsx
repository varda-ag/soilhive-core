import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode } from 'react';
import classnames from 'classnames';
import type { PlacesType } from 'react-tooltip';
import { FormFieldWrapper } from '../FormFieldWrapper/FormFieldWrapper';
import type { ComponentSizeType } from '../types';
import styles from './TextArea.module.scss';

interface Props {
  className?: string;
  textareaClassName?: string;
  size?: ComponentSizeType;
  name?: string;
  label?: string;
  labelTooltip?: string;
  labelTooltipPlace?: PlacesType;
  placeholder?: string;
  value?: string;
  rows?: number;
  maxLength?: number;
  isRequired?: boolean;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isError?: boolean;
  errorMessage?: string;
  helperMessage?: string;
  showCounter?: boolean;
  // Shown right under the box, at the start of the counter's line, e.g. whether what was typed is saved
  footerMessage?: ReactNode;
  symbolsText?: string;
  symbolsLeftText?: string;
  onChange?: (value: string, name?: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

export function TextArea({
  className,
  textareaClassName,
  size = 'small',
  name,
  label,
  labelTooltip,
  labelTooltipPlace,
  placeholder = '',
  value = '',
  rows = 4,
  maxLength,
  isRequired = false,
  isDisabled = false,
  isReadOnly = false,
  isError = false,
  errorMessage,
  helperMessage,
  showCounter = false,
  footerMessage,
  symbolsText = 'symbols',
  symbolsLeftText = 'symbols left',
  onChange,
  onFocus,
  onBlur,
}: Props) {
  const [currentValue, setCurrentValue] = useState(value);
  const [isFocused, setFocused] = useState(false);

  useEffect(() => {
    if (value !== currentValue) setCurrentValue(value);
  }, [value, currentValue]);

  const handleChange = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => {
      const { value } = e.target;
      setCurrentValue(value);
      onChange?.(value, name);
    },
    [onChange, name],
  );

  const handleFocus = useCallback(() => {
    setFocused(true);
    onFocus?.();
  }, [onFocus]);
  const handleBlur = useCallback(() => {
    setFocused(false);
    onBlur?.();
  }, [onBlur]);

  const counterLabel = maxLength ? `${maxLength - currentValue.length} ${symbolsLeftText}` : `${currentValue.length} ${symbolsText}`;
  const counter = showCounter && (
    <span data-testid="sh-ui-textarea-counter" className={styles.Counter}>
      {counterLabel}
    </span>
  );

  return (
    <FormFieldWrapper
      className={className}
      label={label}
      labelTooltip={labelTooltip}
      labelTooltipPlace={labelTooltipPlace}
      size={size}
      isRequired={isRequired}
      isError={isError}
      errorMessage={errorMessage}
      helperMessage={helperMessage}
    >
      <div
        data-testid="sh-ui-textarea"
        className={classnames(
          styles.TextArea,
          { [styles.Invalid]: isError },
          { [styles.Focused]: isFocused },
          { [styles.Disabled]: isDisabled },
          { [styles.ReadOnly]: isReadOnly },
          textareaClassName,
        )}
      >
        <textarea
          data-testid="sh-ui-textareafield"
          name={name}
          placeholder={placeholder}
          value={currentValue}
          rows={rows}
          maxLength={maxLength}
          disabled={isDisabled || isReadOnly}
          className={styles.TextAreaField}
          onChange={handleChange}
          onFocus={handleFocus}
          onBlur={handleBlur}
        />
      </div>
      {footerMessage === undefined ? (
        counter
      ) : (
        <div data-testid="sh-ui-textarea-footer" className={styles.Footer}>
          <div className={styles.FooterMessage}>{footerMessage}</div>
          {counter}
        </div>
      )}
    </FormFieldWrapper>
  );
}
