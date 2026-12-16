import { placeFilterInfo } from 'components/FilteringSidebar/FilterInfo/placeFilterInfo';

// The desktop filter panel is 296px wide at the window's left, its info buttons near its right edge
const DESKTOP_WINDOW = { width: 1440, height: 900 };
const CARD = { width: 331, height: 200 };
const icon = (top: number, left = 250) => ({ top, left, width: 24, height: 24 });

describe('placeFilterInfo', () => {
  describe('right of the icon', () => {
    it('opens right of the icon with the pointer level with the title, at the icon', () => {
      const placement = placeFilterInfo(icon(300), CARD, DESKTOP_WINDOW);

      expect(placement).toEqual({ side: 'right', top: 284, left: 282, maxHeight: 884, pointerOffset: 28 });
    });

    it('lets a long text grow to the window height, moved up to stay in it, the pointer still at the icon', () => {
      const placement = placeFilterInfo(icon(500), { width: 331, height: 700 }, DESKTOP_WINDOW);

      expect(placement).toMatchObject({ side: 'right', top: 900 - 8 - 700, maxHeight: 884 });
      expect(placement.top + placement.pointerOffset).toBe(512);
    });

    it('stays in the window near its bottom, the pointer still at the icon', () => {
      const placement = placeFilterInfo(icon(850), CARD, DESKTOP_WINDOW);

      expect(placement.top).toBe(900 - 8 - 200);
      expect(placement.top + placement.pointerOffset).toBe(862);
    });

    it('stays in the window near its top', () => {
      const placement = placeFilterInfo(icon(0), CARD, DESKTOP_WINDOW);

      expect(placement.top).toBe(8);
      expect(placement.pointerOffset).toBe(16);
    });

    it('keeps a card taller than a short window inside it', () => {
      const placement = placeFilterInfo(icon(100), { width: 331, height: 600 }, { width: 1440, height: 300 });

      expect(placement).toMatchObject({ side: 'right', top: 8, maxHeight: 284 });
    });
  });

  describe('when the window has no room right of the icon', () => {
    const PHONE_WINDOW = { width: 375, height: 812 };

    it('opens under the icon, inside the window, the pointer at the icon', () => {
      const placement = placeFilterInfo(icon(300, 316), { width: 359, height: 200 }, PHONE_WINDOW);

      expect(placement).toEqual({ side: 'bottom', top: 332, left: 8, maxHeight: 472, pointerOffset: 320 });
    });

    it('opens over the icon when it does not fit under it', () => {
      const placement = placeFilterInfo(icon(700, 316), { width: 359, height: 200 }, PHONE_WINDOW);

      expect(placement).toMatchObject({ side: 'top', top: 700 - 8 - 200, maxHeight: 684 });
    });

    it('opens under the icon when neither side fits but more room is under it', () => {
      const placement = placeFilterInfo(icon(100, 316), { width: 359, height: 600 }, { width: 375, height: 400 });

      expect(placement).toMatchObject({ side: 'bottom', top: 132, maxHeight: 260 });
    });

    it('keeps the pointer clear of the card corners', () => {
      const placement = placeFilterInfo(icon(300, 355), { width: 359, height: 200 }, PHONE_WINDOW);

      expect(placement.pointerOffset).toBe(359 - 16);
    });
  });
});
