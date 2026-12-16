import { Request, Response } from 'express';
import PluginAccessService from '../services/PluginAccessService';
import PluginTokenService, { TooManyMintsError } from '../services/PluginTokenService';

const pluginTokenService = new PluginTokenService();
const pluginAccessService = new PluginAccessService();

export const postPluginToken = async (req: Request, res: Response): Promise<void> => {
  const pluginId = req.params['pluginId']! as string;
  try {
    const data = await pluginTokenService.mint(req.customData, pluginId);
    res.set('Cache-Control', 'no-store');
    res.json(data);
  } catch (err) {
    // The error middleware sends no headers of its own
    if (err instanceof TooManyMintsError) {
      res.set('Retry-After', String(err.retryAfterSeconds));
    }
    throw err;
  }
};

export const getPluginAccess = async (req: Request, res: Response): Promise<void> => {
  res.json(await pluginAccessService.getAccess(req.customData, req.params['pluginId']! as string));
};

export const getPluginEntitlements = async (req: Request, res: Response): Promise<void> => {
  res.json(await pluginAccessService.getList(req.customData, req.params['pluginId']! as string));
};

export const putPluginEntitlements = async (req: Request, res: Response): Promise<void> => {
  res.json(await pluginAccessService.setList(req.customData, req.params['pluginId']! as string, req.body));
};
