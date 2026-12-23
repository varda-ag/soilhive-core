import { Request, Response } from 'express';
import EmailSettingsService from '../services/EmailSettingsService';

const emailSettingsService = new EmailSettingsService();

export const getEmailSettings = async (req: Request, res: Response) => {
  res.json(await emailSettingsService.getSettings(req.customData));
};

export const putEmailSettings = async (req: Request, res: Response) => {
  res.json(await emailSettingsService.saveSettings(req.customData, req.body));
};

export const previewEmail = async (req: Request, res: Response) => {
  res.json(await emailSettingsService.preview(req.customData, req.body));
};

export const sendTestEmail = async (req: Request, res: Response) => {
  res.json(await emailSettingsService.sendTest(req.customData, req.body));
};
