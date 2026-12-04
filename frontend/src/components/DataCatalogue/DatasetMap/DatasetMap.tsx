import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { staticMapView, TILE_SIZE } from 'utilities/staticMap';
import type { BoundingBox } from 'types/backend';

import styles from './DatasetMap.module.scss';

// Drawn at this size, then scaled with the card
const MAP_WIDTH = 256;
const MAP_HEIGHT = 240;

const percent = (value: number, total: number) => `${Math.round((value / total) * 100000) / 1000}%`;

interface Props {
  bbox: BoundingBox | null;
}

/** A still map of a Dataset's bounding box: plain images, so it renders on the server and needs no WebGL (docs/adr/0088) */
export function DatasetMap({ bbox }: Props) {
  const { t } = useTranslation('catalogue');
  const { tiles, box } = useMemo(() => staticMapView(bbox, MAP_WIDTH, MAP_HEIGHT), [bbox]);

  return (
    <div className={styles.DatasetMap} data-testid="sh-catalogue-map">
      <div aria-hidden="true">
        {tiles.map(tile => (
          <img
            key={`${tile.left}:${tile.top}`}
            className={styles.Tile}
            src={tile.url}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            style={{
              left: percent(tile.left, MAP_WIDTH),
              top: percent(tile.top, MAP_HEIGHT),
              width: percent(TILE_SIZE, MAP_WIDTH),
              height: percent(TILE_SIZE, MAP_HEIGHT),
            }}
          />
        ))}
        {box && (
          <div
            className={styles.Box}
            data-testid="sh-catalogue-map-box"
            style={{
              left: percent(box.left, MAP_WIDTH),
              top: percent(box.top, MAP_HEIGHT),
              width: percent(box.width, MAP_WIDTH),
              height: percent(box.height, MAP_HEIGHT),
            }}
          />
        )}
      </div>
      <a className={styles.Attribution} href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
        {t('card.map_attribution')}
      </a>
    </div>
  );
}
