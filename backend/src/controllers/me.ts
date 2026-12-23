import { Request, Response } from 'express';
import PreferencesService from '../services/PreferencesService';
import SignInEmailService from '../services/SignInEmailService';

const signInEmailService = new SignInEmailService();
const preferencesService = new PreferencesService();

export const getMe = (req: Request, res: Response): void => {
  res.json(signInEmailService.getMe(req.customData));
};

export const putMe = async (req: Request, res: Response): Promise<void> => {
  res.json(await signInEmailService.putMe(req.customData, req.body.id_token));
};

export const getMyPreferences = async (req: Request, res: Response): Promise<void> => {
  res.json(await preferencesService.getMine(req.customData));
};

export const updateMyPreferences = async (req: Request, res: Response): Promise<void> => {
  res.json(await preferencesService.updateMine(req.customData, req.body));
};
