export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

// Where the card opens: right of the icon, or under or over it when the window leaves no room on its right
export type FilterInfoSide = 'right' | 'bottom' | 'top';

export interface FilterInfoPlacement {
  side: FilterInfoSide;
  top: number;
  left: number;
  // The room the window leaves the card
  maxHeight: number;
  // From the card's top on the right side, from its left under or over the icon: where the pointer meets the card
  pointerOffset: number;
}

// Between the card and the icon: room for the pointer
export const FILTER_INFO_GAP = 8;
export const FILTER_INFO_WINDOW_MARGIN = 8;
// The pointer stays clear of the card's rounded corners
const POINTER_INSET = 16;
// Right of the icon, the pointer meets the card level with the title: 16px of padding, then half its 24px line
const TITLE_CENTER = 28;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

// icon: the info button; card: the card's size before the window limits it, as tall as its text up to its CSS max height
export function placeFilterInfo(icon: Box, card: Size, viewport: Size): FilterInfoPlacement {
  const margin = FILTER_INFO_WINDOW_MARGIN;
  const iconCenterX = icon.left + icon.width / 2;
  const iconCenterY = icon.top + icon.height / 2;

  const besideLeft = icon.left + icon.width + FILTER_INFO_GAP;
  if (besideLeft + card.width + margin <= viewport.width) {
    const maxHeight = viewport.height - 2 * margin;
    const height = Math.min(card.height, maxHeight);
    const top = clamp(iconCenterY - TITLE_CENTER, margin, viewport.height - margin - height);
    return {
      side: 'right',
      top,
      left: besideLeft,
      maxHeight,
      pointerOffset: clamp(iconCenterY - top, POINTER_INSET, height - POINTER_INSET),
    };
  }

  const left = clamp(iconCenterX - card.width / 2, margin, viewport.width - margin - card.width);
  const pointerOffset = clamp(iconCenterX - left, POINTER_INSET, card.width - POINTER_INSET);
  const below = icon.top + icon.height + FILTER_INFO_GAP;
  const roomBelow = viewport.height - margin - below;
  const roomAbove = icon.top - FILTER_INFO_GAP - margin;

  if (card.height <= roomBelow || roomBelow >= roomAbove) {
    return { side: 'bottom', top: below, left, maxHeight: roomBelow, pointerOffset };
  }
  const height = Math.min(card.height, roomAbove);
  return { side: 'top', top: icon.top - FILTER_INFO_GAP - height, left, maxHeight: roomAbove, pointerOffset };
}
