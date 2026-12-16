import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useClickAway } from 'react-use';
import { useTranslation } from 'react-i18next';
import classnames from 'classnames';
import InfoIcon from 'assets/icons/small-info-icon.svg?react';
import CrossIcon from 'assets/icons/small-cross-icon.svg?react';

import { placeFilterInfo, type FilterInfoPlacement } from './placeFilterInfo';
import styles from './FilterInfo.module.scss';

interface Props {
  name: string;
  description: string;
}

interface TextPart {
  text: string;
  bold: boolean;
}

const BOLD_PAIR = /<(strong|b)>([\s\S]*?)<\/\1>/gi;
const BOLD_TAG = /<\/?(?:strong|b)>/gi;

// Descriptions are plain text, but some carry <strong> or <b> tags, like the seeded Agroecological zones one:
// the text in a pair is bold, a tag without its pair is dropped, and anything else is shown as typed
const toParts = (line: string): TextPart[] => {
  const parts: TextPart[] = [];
  const add = (text: string, bold: boolean) => {
    const withoutTags = text.replace(BOLD_TAG, '');
    if (withoutTags) parts.push({ text: withoutTags, bold });
  };
  let end = 0;
  for (const match of line.matchAll(BOLD_PAIR)) {
    add(line.slice(end, match.index), false);
    add(match[2], true);
    end = match.index + match[0].length;
  }
  add(line.slice(end), false);
  return parts;
};

// The info button of a map-based filter, and the card with the filter's description it opens
export function FilterInfo({ name, description }: Props) {
  const { t } = useTranslation('availability');
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cardId = useId();

  const close = useCallback(() => setIsOpen(false), []);

  // Each line the data-admin typed is a paragraph
  const paragraphs = description
    .split('\n')
    .map(line => toParts(line.trim()))
    .filter(parts => parts.some(part => part.text.trim()));
  if (paragraphs.length === 0) return null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="sh-filter-info-button"
        className={classnames(styles.InfoButton, { [styles.Active]: isOpen })}
        aria-label={t('filter.info_open', { name })}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={isOpen ? cardId : undefined}
        // Not a click on the accordion header the button sits in
        onClick={event => {
          event.stopPropagation();
          setIsOpen(open => !open);
        }}
      >
        <InfoIcon aria-hidden="true" />
      </button>
      {isOpen && <FilterInfoCard id={cardId} anchorRef={buttonRef} name={name} paragraphs={paragraphs} onClose={close} />}
    </>
  );
}

interface CardProps {
  id: string;
  anchorRef: RefObject<HTMLButtonElement | null>;
  name: string;
  paragraphs: TextPart[][];
  onClose: () => void;
}

const SIDE_CLASSES = { right: styles.Right, bottom: styles.Bottom, top: styles.Top };

const toBox = (rect: DOMRect) => ({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });

// The nearest ancestor that scrolls: the filter panel's list, which the card opens beside
const scrollingAncestorOf = (element: HTMLElement): HTMLElement => {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return element;
};

function FilterInfoCard({ id, anchorRef, name, paragraphs, onClose }: CardProps) {
  const { t } = useTranslation('availability');
  const cardRef = useRef<HTMLDivElement>(null);
  const descriptionRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [placement, setPlacement] = useState<FilterInfoPlacement | null>(null);

  // Measured hidden at its full size, then placed before the browser paints it
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const card = cardRef.current;
    if (!anchor || !card) return;
    setPlacement(
      placeFilterInfo(
        toBox(anchor.getBoundingClientRect()),
        toBox(scrollingAncestorOf(anchor).getBoundingClientRect()),
        { width: card.offsetWidth, height: card.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [anchorRef]);

  const closeAndRefocus = useCallback(() => {
    onClose();
    anchorRef.current?.focus();
  }, [onClose, anchorRef]);

  // Once placed, the focus goes to the description: a screen reader reads it, and arrow keys scroll it
  const isPlaced = placement !== null;
  useEffect(() => {
    if (isPlaced) descriptionRef.current?.focus({ preventScroll: true });
  }, [isPlaced]);

  // The card sits at the end of the page, so Tab carries on as if it came right after the button
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Tab') return;
    if (event.shiftKey && event.target === closeButtonRef.current) {
      event.preventDefault();
      closeAndRefocus();
    } else if (!event.shiftKey && event.target === descriptionRef.current) {
      // The browser then moves the focus on from the button
      closeAndRefocus();
    }
  };

  // Focus that moves anywhere else, like another info button, closes the card: one card is open at a time
  const onBlur = (event: ReactFocusEvent) => {
    const next = event.relatedTarget;
    if (!next || cardRef.current?.contains(next) || next === anchorRef.current) return;
    onClose();
  };

  // The button toggles the card itself
  useClickAway(cardRef, event => {
    if (anchorRef.current?.contains(event.target as Node)) return;
    onClose();
  });

  // Fixed to the window, the card would leave the button behind when anything under it scrolls or the window resizes
  useEffect(() => {
    const closeOnScroll = (event: Event) => {
      if (cardRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeAndRefocus();
    };
    window.addEventListener('scroll', closeOnScroll, true);
    window.addEventListener('resize', onClose);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('scroll', closeOnScroll, true);
      window.removeEventListener('resize', onClose);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [onClose, closeAndRefocus]);

  const style: CSSProperties = placement
    ? ({
        top: placement.top,
        left: placement.left,
        maxHeight: `min(22.5rem, ${placement.maxHeight}px)`,
        '--pointer-offset': `${placement.pointerOffset}px`,
      } as CSSProperties)
    : { top: 0, left: 0, visibility: 'hidden' };

  return createPortal(
    <div
      ref={cardRef}
      id={id}
      role="dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      data-testid="sh-filter-info-card"
      data-side={placement?.side}
      className={classnames(styles.Card, placement && SIDE_CLASSES[placement.side])}
      style={style}
      // React passes events up through the portal: a click here would toggle the accordion the button sits in
      onClick={event => event.stopPropagation()}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    >
      <div className={styles.Header}>
        <h3 id={titleId} className={styles.Title}>
          {name}
        </h3>
        <button
          ref={closeButtonRef}
          type="button"
          className={styles.CloseButton}
          aria-label={t('filter.info_close')}
          onClick={closeAndRefocus}
        >
          <CrossIcon aria-hidden="true" />
        </button>
      </div>
      <div ref={descriptionRef} id={descriptionId} className={styles.Description} tabIndex={0}>
        {paragraphs.map((parts, index) => (
          <p key={index}>{parts.map((part, partIndex) => (part.bold ? <strong key={partIndex}>{part.text}</strong> : part.text))}</p>
        ))}
      </div>
    </div>,
    document.body,
  );
}
