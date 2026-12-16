import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { gunzipTile } from '../data-layer/MapTiles';

/** Sends a gzipped MVT tile as is to a client that accepts gzip, else unzipped; 204 when there is no tile. */
export const sendTile = async (req: Request, res: Response, data: Buffer | null): Promise<void> => {
  if (!data) {
    res.sendStatus(StatusCodes.NO_CONTENT);
    return;
  }
  res.type('application/vnd.mapbox-vector-tile').vary('Accept-Encoding');
  // Every browser accepts gzip
  if (req.acceptsEncodings('gzip')) {
    res.set('Content-Encoding', 'gzip').send(data);
  } else {
    res.send(await gunzipTile(data));
  }
};
