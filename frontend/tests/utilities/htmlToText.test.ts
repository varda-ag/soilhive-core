import { htmlToText } from '../../src/utilities/htmlToText';

describe('htmlToText', () => {
  it('drops the tags and their attributes, keeping the words', () => {
    expect(htmlToText('<p><span style="color: rgb(38, 38, 38);">CLSoilMaps</span></p>')).toBe('CLSoilMaps');
    expect(htmlToText("WoSIS is a '<strong>dynamic dataset</strong>' with <em>new</em> data")).toBe(
      "WoSIS is a 'dynamic dataset' with new data",
    );
  });

  it('keeps words apart across paragraphs and line breaks, not inside a word', () => {
    expect(htmlToText('<p>First.</p><p>Second<br>third</p><ul><li>one</li><li>two</li></ul>')).toBe('First. Second third one two');
    expect(htmlToText('H<sub>2</sub>O')).toBe('H2O');
  });

  it('reads entities once', () => {
    expect(htmlToText('<p>pH &gt; 7 &amp; K &lt; 2&nbsp;mg, Paran&aacute;</p>')).toBe('pH > 7 & K < 2 mg, Paraná');
    expect(htmlToText('<p>modelling &amp;amp; monitoring</p>')).toBe('modelling &amp; monitoring');
  });

  it('leaves out script and style content', () => {
    expect(htmlToText('<style>p { color: red }</style><p>Soil</p><script>alert(1)</script>')).toBe('Soil');
  });

  it('keeps plain text as it is, apart from extra white space', () => {
    expect(htmlToText('  Mercury (Hg)  in topsoil  (0-20cm)\n')).toBe('Mercury (Hg) in topsoil (0-20cm)');
    expect(htmlToText('pH < 5 and > 4')).toBe('pH < 5 and > 4');
  });

  it('is empty for markup with no text', () => {
    expect(htmlToText('<p><br></p>')).toBe('');
  });
});
