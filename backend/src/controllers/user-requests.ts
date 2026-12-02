import { Request, Response } from 'express';
import StatusCodes from 'http-status-codes';
import UserRequestService from '../services/UserRequestService';
import type { UserRequestKind } from '../types/UserRequests';

const userRequestService = new UserRequestService();

const requestIdOf = (req: Request): string => req.params['requestId']! as string;

export const createUserRequest = async (req: Request, res: Response) => {
  res.status(StatusCodes.CREATED).json(await userRequestService.createUserRequest(req.customData, req.body));
};

export const getMyUserRequests = async (req: Request, res: Response) => {
  res.json(await userRequestService.listMine(req.customData));
};

export const getUserRequests = async (req: Request, res: Response) => {
  const status = (req.query['status'] as 'pending' | 'all' | undefined) ?? 'pending';
  res.json(await userRequestService.listForAdmins(req.customData, status, req.query['kind'] as UserRequestKind | undefined));
};

export const decideAccessRequest = async (req: Request, res: Response) => {
  res.json(await userRequestService.decide(req.customData, requestIdOf(req), req.body.decisions));
};

export const closeUserRequest = async (req: Request, res: Response) => {
  res.json(await userRequestService.close(req.customData, requestIdOf(req), req.body?.reason));
};

export const setUserRequestAdminNotes = async (req: Request, res: Response) => {
  res.json(await userRequestService.setAdminNotes(req.customData, requestIdOf(req), req.body.admin_notes));
};

export const withdrawUserRequest = async (req: Request, res: Response) => {
  await userRequestService.withdraw(req.customData, requestIdOf(req));
  res.sendStatus(StatusCodes.NO_CONTENT);
};
