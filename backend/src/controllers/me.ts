import { Request, Response } from 'express';
import SignInEmailService from '../services/SignInEmailService';

const signInEmailService = new SignInEmailService();

export const getMe = (req: Request, res: Response): void => {
  res.json(signInEmailService.getMe(req.customData));
};

export const putMe = async (req: Request, res: Response): Promise<void> => {
  res.json(await signInEmailService.putMe(req.customData, req.body.id_token));
};
