import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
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
    .map(line => line.trim())
    .filter(Boolean);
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
  paragraphs: string[];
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
  const titleId = useId();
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
      data-testid="sh-filter-info-card"
      data-side={placement?.side}
      className={classnames(styles.Card, placement && SIDE_CLASSES[placement.side])}
      style={style}
      // React passes events up through the portal: a click here would toggle the accordion the button sits in
      onClick={event => event.stopPropagation()}
    >
      <div className={styles.Header}>
        <h3 id={titleId} className={styles.Title}>
          {name}
        </h3>
        <button type="button" className={styles.CloseButton} aria-label={t('filter.info_close')} onClick={closeAndRefocus}>
          <CrossIcon aria-hidden="true" />
        </button>
      </div>
      <div className={styles.Description}>
        {paragraphs.map((paragraph, index) => (
          <p key={index}>{paragraph}</p>
        ))}
      </div>
    </div>,
    document.body,
  );
}
