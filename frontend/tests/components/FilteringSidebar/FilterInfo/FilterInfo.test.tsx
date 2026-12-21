import { act, fireEvent, render, screen } from '@testing-library/react';
import { FilterInfo } from 'components/FilteringSidebar/FilterInfo/FilterInfo';

const NAME = 'Agroecological zones v4';
const DESCRIPTION = 'The FAO and the IIASA developed the AEZ framework.\n\nAEZ relies on land evaluation principles.';

const rect = (top: number, left: number, width: number, height: number) =>
  ({ top, left, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

// The filter panel: its scrolling list holds an accordion header, whose click toggles the accordion
function renderInPanel(description = DESCRIPTION) {
  const onHeaderClick = jest.fn();
  render(
    <div data-testid="panel" style={{ overflowY: 'auto' }}>
      <div role="button" onClick={onHeaderClick}>
        {NAME}
        <FilterInfo name={NAME} description={description} />
      </div>
    </div>,
  );
  return { onHeaderClick };
}

const infoButton = () => screen.getByRole('button', { name: 'About {{name}}' });
const card = () => screen.queryByRole('dialog');

describe('FilterInfo', () => {
  afterEach(() => jest.restoreAllMocks());

  it('shows no button for a filter without a description', () => {
    renderInPanel(' \n ');

    expect(screen.queryByTestId('sh-filter-info-button')).not.toBeInTheDocument();
  });

  it('opens a card with the filter name and each line of the description as a paragraph', () => {
    renderInPanel();

    fireEvent.click(infoButton());

    expect(card()).toHaveAccessibleName(NAME);
    expect(infoButton()).toHaveAttribute('aria-expanded', 'true');
    expect(infoButton()).toHaveAttribute('aria-controls', card()!.id);
    const paragraphs = card()!.querySelectorAll('p');
    expect(Array.from(paragraphs, p => p.textContent)).toEqual([
      'The FAO and the IIASA developed the AEZ framework.',
      'AEZ relies on land evaluation principles.',
    ]);
  });

  it('opens and closes without toggling the accordion it sits in', () => {
    const { onHeaderClick } = renderInPanel();

    fireEvent.click(infoButton());
    fireEvent.click(screen.getByText('AEZ relies on land evaluation principles.'));
    fireEvent.click(infoButton());

    expect(card()).not.toBeInTheDocument();
    expect(onHeaderClick).not.toHaveBeenCalled();
  });

  it('closes with its close button and gives the focus back to the info button', () => {
    renderInPanel();
    fireEvent.click(infoButton());

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(card()).not.toBeInTheDocument();
    expect(infoButton()).toHaveFocus();
    expect(infoButton()).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes with Escape', () => {
    renderInPanel();
    fireEvent.click(infoButton());

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(card()).not.toBeInTheDocument();
    expect(infoButton()).toHaveFocus();
  });

  it('closes on a click outside it, and stays open on a click inside it', () => {
    renderInPanel();
    fireEvent.click(infoButton());

    fireEvent.mouseDown(card()!);
    expect(card()).toBeInTheDocument();

    fireEvent.mouseDown(document.body);
    expect(card()).not.toBeInTheDocument();
  });

  it('closes when the panel scrolls, and stays open when its own description scrolls', () => {
    renderInPanel();
    fireEvent.click(infoButton());

    fireEvent.scroll(card()!.lastElementChild!);
    expect(card()).toBeInTheDocument();

    fireEvent.scroll(screen.getByTestId('panel'));
    expect(card()).not.toBeInTheDocument();
  });

  it('opens right of its icon, the pointer at it, level with the title', () => {
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'panel') return rect(56, 0, 296, 844);
      if (this.dataset.testid === 'sh-filter-info-button') return rect(300, 250, 24, 24);
      return rect(0, 0, 0, 0);
    });
    jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(331);
    jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200);
    renderInPanel();

    fireEvent.click(infoButton());

    expect(card()).toHaveAttribute('data-side', 'right');
    expect(card()).toHaveStyle({ top: '284px', left: '282px', '--pointer-offset': '28px' });
    expect(card()).not.toHaveStyle({ visibility: 'hidden' });
  });

  // The CSS caps the card at the smaller of its own max height and this room, so an inline max-height would undo the cap
  it('gives the card the room the window leaves it, without an inline max height', () => {
    jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
    renderInPanel();

    fireEvent.click(infoButton());

    expect(card()).toHaveStyle({ '--room-height': `${window.innerHeight - 16}px` });
    expect(card()!.style.maxHeight).toBe('');
  });

  describe('from the keyboard', () => {
    it('moves the focus to the description, so arrow keys scroll it, and names the card by it', () => {
      renderInPanel();

      fireEvent.click(infoButton());

      expect(card()!.lastElementChild).toHaveFocus();
      expect(card()).toHaveAccessibleDescription(
        'The FAO and the IIASA developed the AEZ framework. AEZ relies on land evaluation principles.',
      );
    });

    it('closes the card on Tab past the description, and Tab carries on from the button', () => {
      renderInPanel();
      fireEvent.click(infoButton());

      fireEvent.keyDown(card()!.lastElementChild!, { key: 'Tab' });

      expect(card()).not.toBeInTheDocument();
      expect(infoButton()).toHaveFocus();
    });

    it('closes the card and gives the focus back to the button on Shift+Tab before the close button', () => {
      renderInPanel();
      fireEvent.click(infoButton());
      const close = screen.getByRole('button', { name: 'Close' });
      act(() => close.focus());

      fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });

      expect(card()).not.toBeInTheDocument();
      expect(infoButton()).toHaveFocus();
    });

    it('keeps one card open when another button is opened', () => {
      render(
        <div style={{ overflowY: 'auto' }}>
          <FilterInfo name="Land cover" description="Copernicus land cover" />
          <FilterInfo name="Soil groups" description="WRB soil groups" />
        </div>,
      );
      const [landCover, soilGroups] = screen.getAllByRole('button', { name: 'About {{name}}' });
      act(() => landCover.focus());
      fireEvent.click(landCover);

      act(() => soilGroups.focus());
      fireEvent.click(soilGroups);

      expect(screen.getAllByRole('dialog').map(dialog => dialog.querySelector('h3')!.textContent)).toEqual(['Soil groups']);
    });
  });

  describe('bold text', () => {
    it('shows text between strong or b tags in bold', () => {
      renderInPanel('The <strong>FAO</strong> and the <b>IIASA</b> built AEZ.');

      fireEvent.click(infoButton());

      const paragraph = card()!.querySelector('p')!;
      expect(paragraph).toHaveTextContent('The FAO and the IIASA built AEZ.');
      expect(Array.from(paragraph.querySelectorAll('strong'), bold => bold.textContent)).toEqual(['FAO', 'IIASA']);
    });

    it('drops a bold tag that is never closed, as the seeded Agroecological zones text has', () => {
      renderInPanel('Relative humidity) gives a <strong>general characterization of climatic resources.');

      fireEvent.click(infoButton());

      expect(card()!.querySelector('p')).toHaveTextContent(
        /^Relative humidity\) gives a general characterization of climatic resources\.$/,
      );
      expect(card()!.querySelector('strong')).not.toBeInTheDocument();
    });

    it('leaves any other angle brackets as typed', () => {
      renderInPanel('pH < 5 where a<b and c>d, <em>as is</em>');

      fireEvent.click(infoButton());

      expect(card()!.querySelector('p')!.textContent).toBe('pH < 5 where a<b and c>d, <em>as is</em>');
    });
  });
});
