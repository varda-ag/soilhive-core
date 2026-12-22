import { NextFunction, Request, Response } from 'express';
import {
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_URL_FULL,
  ATTR_URL_PATH,
  ATTR_NETWORK_PEER_ADDRESS,
  ATTR_USER_AGENT_ORIGINAL,
} from '@opentelemetry/semantic-conventions';
import { log } from '../utils/logger';

const skip = ['/health', '/ready'];

// A download link's token is all it takes to download the file
const redactToken = (url: string): string => url.replace(/([?&]token=)[^&]*/g, '$1***');

export const loggingMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  const start = Date.now();
  res.on('finish', () => {
    const duration_ms = Date.now() - start;
    const { statusCode } = res;
    const url = redactToken(req.originalUrl);
    const attrs = {
      [ATTR_HTTP_REQUEST_METHOD]: req.method,
      [ATTR_URL_PATH]: req.path,
      [ATTR_URL_FULL]: url,
      [ATTR_HTTP_RESPONSE_STATUS_CODE]: statusCode,
      [ATTR_USER_AGENT_ORIGINAL]: req.headers['user-agent'],
      [ATTR_NETWORK_PEER_ADDRESS]: req.ip,
      duration_ms,
      // No customData on /health, /ready or a request refused before it is set
      ...(req.customData?.token?.pluginId ? { 'soilhive.plugin_id': req.customData.token.pluginId } : {}),
    };
    const message = `${req.method} ${url} ${statusCode} ${duration_ms}ms`;
    if (statusCode >= 400) {
      log.error(message, attrs);
    } else {
      if (!skip.includes(req.path)) {
        log.info(message, attrs);
      }
    }
  });
  next();
};
