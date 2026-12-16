import { placeFilterInfo } from 'components/FilteringSidebar/FilterInfo/placeFilterInfo';

// The desktop filter panel: 296px wide at the window's left, under the 56px header
const DESKTOP_PANEL = { top: 56, left: 0, width: 296, height: 844 };
const DESKTOP_WINDOW = { width: 1440, height: 900 };
const CARD = { width: 331, height: 200 };
const icon = (top: number, left = 250) => ({ top, left, width: 16, height: 16 });

describe('placeFilterInfo', () => {
  describe('beside the panel', () => {
    it('opens right of the panel with the pointer level with the title, at the icon', () => {
      const placement = placeFilterInfo(icon(300), DESKTOP_PANEL, CARD, DESKTOP_WINDOW);

      expect(placement).toEqual({ side: 'right', top: 280, left: 304, maxHeight: 884, pointerOffset: 28 });
    });

    it('stays in the window near its bottom, the pointer still at the icon', () => {
      const placement = placeFilterInfo(icon(850), DESKTOP_PANEL, CARD, DESKTOP_WINDOW);

      expect(placement.top).toBe(900 - 8 - 200);
      expect(placement.top + placement.pointerOffset).toBe(858);
    });

    it('stays in the window near its top', () => {
      const placement = placeFilterInfo(icon(0), DESKTOP_PANEL, CARD, DESKTOP_WINDOW);

      expect(placement.top).toBe(8);
      expect(placement.pointerOffset).toBe(16);
    });

    it('keeps a full-height card inside a short window', () => {
      const placement = placeFilterInfo(icon(100), DESKTOP_PANEL, { width: 331, height: 360 }, { width: 1440, height: 300 });

      expect(placement).toMatchObject({ side: 'right', top: 8, maxHeight: 284 });
    });
  });

  describe('when the panel fills the window', () => {
    const PHONE_PANEL = { top: 120, left: 0, width: 375, height: 692 };
    const PHONE_WINDOW = { width: 375, height: 812 };

    it('opens under the icon, inside the window, the pointer at the icon', () => {
      const placement = placeFilterInfo(icon(300, 320), PHONE_PANEL, { width: 359, height: 200 }, PHONE_WINDOW);

      expect(placement).toEqual({ side: 'bottom', top: 324, left: 8, maxHeight: 480, pointerOffset: 320 });
    });

    it('opens over the icon when it does not fit under it', () => {
      const placement = placeFilterInfo(icon(700, 320), PHONE_PANEL, { width: 359, height: 200 }, PHONE_WINDOW);

      expect(placement).toMatchObject({ side: 'top', top: 700 - 8 - 200, maxHeight: 684 });
    });

    it('opens under the icon when neither side fits but more room is under it', () => {
      const placement = placeFilterInfo(icon(100, 320), PHONE_PANEL, { width: 359, height: 360 }, { width: 375, height: 400 });

      expect(placement).toMatchObject({ side: 'bottom', top: 124, maxHeight: 268 });
    });

    it('keeps the pointer clear of the card corners', () => {
      const placement = placeFilterInfo(icon(300, 359), PHONE_PANEL, { width: 359, height: 200 }, PHONE_WINDOW);

      expect(placement.pointerOffset).toBe(359 - 16);
    });
  });
});
