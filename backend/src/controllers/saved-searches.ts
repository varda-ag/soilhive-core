import { Request, Response } from 'express';
import StatusCodes from 'http-status-codes';
import SavedSearchService from '../services/SavedSearchService';

const savedSearchService = new SavedSearchService();

const savedSearchIdOf = (req: Request): string => req.params['savedSearchId']! as string;

export const getMySavedSearches = async (req: Request, res: Response) => {
  res.json(await savedSearchService.listMine(req.customData));
};

export const getSavedSearch = async (req: Request, res: Response) => {
  res.json(await savedSearchService.getMine(req.customData, savedSearchIdOf(req)));
};

export const createSavedSearch = async (req: Request, res: Response) => {
  res.status(StatusCodes.CREATED).json(await savedSearchService.create(req.customData, req.body));
};

export const updateSavedSearch = async (req: Request, res: Response) => {
  res.json(await savedSearchService.update(req.customData, savedSearchIdOf(req), req.body));
};

export const deleteSavedSearch = async (req: Request, res: Response) => {
  await savedSearchService.delete(req.customData, savedSearchIdOf(req));
  res.sendStatus(StatusCodes.NO_CONTENT);
};
