import { staticMapView } from '../../src/utilities/staticMap';

const tileUrl = (z: number, x: number, y: number) => `${z}/${x}/${y}`;

describe('staticMapView', () => {
  it('shows the whole world at zoom 0 with no bounding box', () => {
    const view = staticMapView(null, 256, 240, tileUrl);
    expect(view.box).toBeNull();
    expect(view.tiles).toEqual([{ url: '0/0/0', left: 0, top: -8 }]);
  });

  it('zooms in until the box fills at most 80% of the map', () => {
    // Most of Europe
    const view = staticMapView([-10, 35, 30, 60], 256, 240, tileUrl);
    const zoom = Number(view.tiles[0].url.split('/')[0]);
    expect(zoom).toBe(2);
    expect(view.box!.width).toBeLessThanOrEqual(256 * 0.8);
    expect(view.box!.height).toBeLessThanOrEqual(240 * 0.8);
  });

  it('centres the box on the map', () => {
    const { box } = staticMapView([10, 40, 20, 50], 256, 240, tileUrl);
    expect(box!.left + box!.width / 2).toBeCloseTo(128, 0);
    expect(box!.top + box!.height / 2).toBeCloseTo(120, 0);
  });

  it('covers the map with tiles, and only rows that exist', () => {
    const { tiles } = staticMapView([10, 40, 20, 50], 256, 240, tileUrl);
    for (const tile of tiles) {
      const [z, , y] = tile.url.split('/').map(Number);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(2 ** z);
    }
    const lefts = tiles.map(tile => tile.left);
    const tops = tiles.map(tile => tile.top);
    expect(Math.min(...lefts)).toBeLessThanOrEqual(0);
    expect(Math.max(...lefts) + 256).toBeGreaterThanOrEqual(256);
    expect(Math.min(...tops)).toBeLessThanOrEqual(0);
    expect(Math.max(...tops) + 256).toBeGreaterThanOrEqual(240);
  });

  it('wraps tile columns across the antimeridian', () => {
    // Fiji: west > east
    const { tiles, box } = staticMapView([177, -21, -178, -12], 256, 240, tileUrl);
    const zoom = Number(tiles[0].url.split('/')[0]);
    const columns = tiles.map(tile => Number(tile.url.split('/')[1]));
    expect(columns).toContain(0);
    expect(columns).toContain(2 ** zoom - 1);
    expect(box!.width).toBeGreaterThan(0);
  });

  it('caps the zoom and keeps a single point visible', () => {
    const { tiles, box } = staticMapView([12.5, 41.9, 12.5, 41.9], 256, 240, tileUrl);
    expect(Number(tiles[0].url.split('/')[0])).toBe(9);
    expect(box!.width).toBe(6);
    expect(box!.height).toBe(6);
  });
});
