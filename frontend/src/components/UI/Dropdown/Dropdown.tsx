import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useClickAway } from 'react-use';
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';

import classnames from 'classnames';

import ArrowDownIcon from '../assets/icons/dropdown-arrow-down-icon.svg?react';
import ArrowUpIcon from '../assets/icons/dropdown-arrow-up-icon.svg?react';
import { FormFieldWrapper } from '../FormFieldWrapper/FormFieldWrapper';
import { Menu } from '../Menu/Menu';
import type { ComponentSizeType, MenuOption } from '../types';
import { isInIframe } from 'utilities/embedding';

import styles from './Dropdown.module.scss';

interface Props {
  className?: string;
  inputClassName?: string;
  optionsClassName?: string;
  size?: ComponentSizeType;
  name?: string;
  label?: string;
  labelTooltip?: string;
  placeholder?: string;
  options: MenuOption[];
  value?: string | string[];
  isMultiselect?: boolean;
  isRequired?: boolean;
  isDisabled?: boolean;
  isReadOnly?: boolean;
  isError?: boolean;
  errorMessage?: string;
  helperMessage?: string;
  showSelectedCheckIcon?: boolean;
  // Single select only. The field takes typed text, and the menu lists only the options whose name
  // has it, in any case and with or without accents. Enter picks the first of them.
  isSearchable?: boolean;
  // Shown in place of the menu while no option's name has the typed text.
  noMatchesMessage?: string;
  // In px. The open menu is at least this wide, past the field if need be, and inside the window.
  menuMinWidth?: number;
  onChange: (selectedOption: string | string[], name?: string) => void;
}

// Text as the search compares it: in lower case, without accents, and with plain apostrophes, so
// "turk" finds "Türkiye" and "cote d'ivoire" finds "Côte d’Ivoire"
const searchableText = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[‘’]/g, "'").toLowerCase();

const WINDOW_MARGIN = 8;

// As wide as the field, or as menuMinWidth: then lined up with the field's left edge, or its right
// edge when it would go past the window
const menuPlacement = (rect: DOMRect, minWidth?: number): CSSProperties => {
  const fieldWidth = rect.width + 4;
  if (!minWidth || minWidth <= fieldWidth) return { left: rect.left - 2, width: fieldWidth };
  const width = Math.max(fieldWidth, Math.min(minWidth, window.innerWidth - 2 * WINDOW_MARGIN));
  const left = rect.left - 2 + width > window.innerWidth - WINDOW_MARGIN ? rect.right + 2 - width : rect.left - 2;
  return { left: Math.max(WINDOW_MARGIN, left), width };
};

// With less room than this below the field, the menu opens above it: the menu's max-height
const MIN_SPACE_BELOW = 240;

// Fixed to the window, under the field or above it
const menuStyleFor = (rect: DOMRect, isAbove: boolean, minWidth?: number): CSSProperties =>
  isAbove
    ? { position: 'fixed', bottom: window.innerHeight - rect.top + 2, ...menuPlacement(rect, minWidth) }
    : { position: 'fixed', top: rect.bottom + 2, ...menuPlacement(rect, minWidth) };

export function Dropdown({
  className,
  inputClassName,
  optionsClassName,
  size = 'medium',
  name,
  label,
  labelTooltip,
  placeholder = '',
  options,
  value,
  isMultiselect,
  isRequired = false,
  isDisabled,
  isReadOnly,
  isError,
  errorMessage,
  helperMessage,
  showSelectedCheckIcon = false,
  isSearchable = false,
  noMatchesMessage,
  menuMinWidth,
  onChange,
}: Props) {
  const getOptionsData = useCallback(
    (selected: string | string[]): MenuOption[] | undefined => {
      return options.filter(({ code }) => selected.includes(code));
    },
    [options],
  );

  const [currentValues, setCurrentValues] = useState<string[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  // The menu is open but hidden while it is checked against what the visitor sees (in an iframe)
  const [isPlacingMenu, setIsPlacingMenu] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const sizeClass = useMemo(
    () =>
      ({
        medium: styles.Medium,
        small: styles.Small,
        tiny: styles.Tiny,
      })[size],
    [size],
  );

  const ArrowIcon = useMemo(() => (isOpen ? ArrowUpIcon : ArrowDownIcon), [isOpen]);

  const currentlySelectedOptions = useMemo(
    () => (currentValues.length ? getOptionsData(currentValues) : null),
    [getOptionsData, currentValues],
  );

  const currentlySelectedOptionsCodes = useMemo(() => currentlySelectedOptions?.map(({ code }) => code) || [], [currentlySelectedOptions]);

  const currentlySelectedOptionsString = useMemo(
    () => currentlySelectedOptions?.map(({ name }) => name).join(', ') || '',
    [currentlySelectedOptions],
  );

  // The options whose name has the typed text, or every option while none is typed.
  const shownOptions = useMemo(() => {
    const text = searchableText(searchText.trim());
    return text ? options.filter(({ name }) => searchableText(name).includes(text)) : options;
  }, [options, searchText]);

  const openDropdown = useCallback(() => {
    if (isOpen || isDisabled || isReadOnly) return;
    if (dropdownRef.current) {
      const rect = dropdownRef.current.getBoundingClientRect();
      const isAbove = window.innerHeight - rect.bottom < MIN_SPACE_BELOW;
      setMenuStyle(menuStyleFor(rect, isAbove, menuMinWidth));
      // In an iframe the window is the whole page, not the part of it the visitor sees
      setIsPlacingMenu(!isAbove && isInIframe() && typeof IntersectionObserver !== 'undefined');
    }
    inputRef.current?.focus();
    setIsOpen(true);
  }, [isOpen, isDisabled, isReadOnly, menuMinWidth]);

  // Closing drops the typed text.
  const closeDropdown = useCallback(() => {
    setIsOpen(false);
    setIsPlacingMenu(false);
    setSearchText('');
  }, []);

  const toggleDropdown = useCallback(() => {
    if (isOpen) {
      closeDropdown();
    } else {
      openDropdown();
    }
  }, [isOpen, openDropdown, closeDropdown]);

  const handleSelection = useCallback(
    (options: string[]) => {
      setCurrentValues(options);
      if (isMultiselect) {
        onChange(options, name);
        return;
      }
      closeDropdown();
      onChange(options[0], name);
    },
    [onChange, name, isMultiselect, closeDropdown],
  );

  // Enter picks the first option the typed text shows, ArrowDown opens, and Escape and Tab close.
  const handleSearchKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        // Never submits a form around the field.
        event.preventDefault();
        const firstMatch = shownOptions.find(({ isDisabled }) => !isDisabled);
        if (isOpen && searchText.trim() && firstMatch) {
          handleSelection([firstMatch.code]);
        }
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        openDropdown();
      } else if (event.key === 'Escape' && isOpen) {
        // Only the menu closes, not a modal around the field.
        event.stopPropagation();
        closeDropdown();
      } else if (event.key === 'Tab') {
        closeDropdown();
      }
    },
    [shownOptions, isOpen, searchText, handleSelection, openDropdown, closeDropdown],
  );

  // Not through the label: it would focus the field, and so open the menu again.
  const handleArrowClick = useCallback(
    (event: MouseEvent<SVGSVGElement>) => {
      event.preventDefault();
      event.stopPropagation();
      toggleDropdown();
    },
    [toggleDropdown],
  );

  useClickAway(
    dropdownRef,
    e => {
      if (portalRef.current?.contains(e.target as Node)) return;
      closeDropdown();
    },
    ['click'],
  );

  useEffect(() => {
    if (!isOpen) return;
    const close = (event: Event) => {
      // The typed text can scroll the field.
      if (portalRef.current?.contains(event.target as Node) || dropdownRef.current?.contains(event.target as Node)) return;
      closeDropdown();
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [isOpen, closeDropdown]);

  // In an iframe, the menu opening below the field moves above it when what the visitor sees cuts it
  // off below. The observer clips the menu by the top-level window, even through a cross-origin frame.
  useEffect(() => {
    const menu = portalRef.current;
    if (!isOpen || !isPlacingMenu || !menu) return;
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      const isCutOffBelow = !!entry && (!entry.isIntersecting || entry.intersectionRect.bottom < entry.boundingClientRect.bottom - 1);
      if (isCutOffBelow && dropdownRef.current) {
        setMenuStyle(menuStyleFor(dropdownRef.current.getBoundingClientRect(), true, menuMinWidth));
      }
      setIsPlacingMenu(false);
    });
    observer.observe(menu);
    return () => observer.disconnect();
  }, [isOpen, isPlacingMenu, menuMinWidth]);

  useEffect(() => {
    if (Array.isArray(value)) {
      setCurrentValues(value);
    } else {
      setCurrentValues(value ? [value] : []);
    }
  }, [value]);

  const hasNoMatches = shownOptions.length === 0 && searchText.trim() !== '';
  // Focused, the field holds the typed text, and shows the selected option in its place.
  const showsSelectionAsPlaceholder = isFocused && !!currentlySelectedOptionsString;

  return (
    <FormFieldWrapper
      className={className}
      label={label}
      labelTooltip={labelTooltip}
      size={size}
      isRequired={isRequired}
      isError={isError}
      errorMessage={errorMessage}
      helperMessage={helperMessage}
    >
      <div
        data-testid="sh-ui-dropdown"
        className={classnames(
          styles.Dropdown,
          sizeClass,
          { [styles.Active]: isOpen },
          { [styles.Invalid]: isError },
          { [styles.Disabled]: isDisabled },
          { [styles.ReadOnly]: isReadOnly },
          { [styles.Searchable]: isSearchable },
          { [styles.Multiselect]: isMultiselect },
          inputClassName,
        )}
        ref={dropdownRef}
      >
        <div className={styles.DropdownInput} onClick={isSearchable ? openDropdown : toggleDropdown}>
          {isSearchable ? (
            <input
              ref={inputRef}
              className={classnames(styles.SelectedOption, styles.SearchInput, { [styles.ShowsSelection]: showsSelectionAsPlaceholder })}
              role="combobox"
              aria-expanded={isOpen}
              aria-autocomplete="list"
              autoComplete="off"
              value={isFocused ? searchText : currentlySelectedOptionsString}
              placeholder={showsSelectionAsPlaceholder ? currentlySelectedOptionsString : placeholder}
              disabled={isDisabled}
              readOnly={isReadOnly}
              onFocus={() => {
                setIsFocused(true);
                openDropdown();
              }}
              onBlur={() => setIsFocused(false)}
              onChange={event => {
                setSearchText(event.target.value);
                openDropdown();
              }}
              onKeyDown={handleSearchKeyDown}
            />
          ) : (
            <div
              className={classnames(styles.SelectedOption, {
                [styles.Placeholder]: !currentlySelectedOptionsString,
              })}
            >
              {currentlySelectedOptionsString || placeholder}
            </div>
          )}
          <ArrowIcon className={styles.ArrowIcon} onClick={isSearchable ? handleArrowClick : undefined} />
        </div>
        {isOpen &&
          createPortal(
            <div
              ref={portalRef}
              style={isPlacingMenu ? { ...menuStyle, visibility: 'hidden' } : menuStyle}
              className={classnames(styles.PortalMenu, { [styles.Hidden]: hasNoMatches && !noMatchesMessage })}
            >
              {/* Hidden, not unmounted, while nothing matches: the Menu reads the selected option only once. */}
              <Menu
                size={size}
                className={classnames(styles.FullWidthMenu, { [styles.Hidden]: hasNoMatches }, optionsClassName)}
                options={shownOptions}
                isMultiselect={isMultiselect}
                keepSelection={true}
                selectedOptions={currentlySelectedOptionsCodes}
                showSelectedCheckIcon={showSelectedCheckIcon}
                onSelect={handleSelection}
              />
              {hasNoMatches && <div className={classnames(styles.NoMatches, sizeClass)}>{noMatchesMessage}</div>}
            </div>,
            document.body,
          )}
      </div>
    </FormFieldWrapper>
  );
}
