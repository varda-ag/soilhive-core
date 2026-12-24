import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import PreferencesService from '../services/PreferencesService';
import SignInEmailService from '../services/SignInEmailService';
import { ErrorResponse } from '../utils/error';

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
  // The validator asks for a body only when its schema has a required key, and Preferences has none
  if (!req.body) {
    throw new ErrorResponse('The request has no body', StatusCodes.BAD_REQUEST);
  }
  res.json(await preferencesService.updateMine(req.customData, req.body));
};
