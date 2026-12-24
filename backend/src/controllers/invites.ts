import { Request, Response } from 'express';
import StatusCodes from 'http-status-codes';
import { enqueueInviteSent } from '../jobs/notification-email/userEmailEvents';
import InviteService from '../services/InviteService';
import type { InviteCreated } from '../types/Invites';

const inviteService = new InviteService();

/**
 * Queues the email here, not in InviteService: FileService imports that one, through ConfigService, and the email queue
 * imports every job, one of which needs FileService as it loads. It is still in the transaction that saves the Invite.
 */
export const createInvite = async (req: Request, res: Response) => {
  const invite = await inviteService.createInvite(req.customData, req.body);
  const { recipient, token, expires_at } = invite;
  const email_status = recipient
    ? await enqueueInviteSent(req.customData.entityManager, recipient, token, new Date(expires_at))
    : 'no_recipient';
  res.status(StatusCodes.CREATED).json({ ...invite, email_status } satisfies InviteCreated);
};

export const redeemInvite = async (req: Request, res: Response) => {
  res.json({ grants: await inviteService.redeemInvite(req.customData, req.body.token) });
};

export const getInvites = async (req: Request, res: Response) => {
  const configId = req.query['config_id'] as string | undefined;
  const datasetId = req.query['dataset_id'] as string | undefined;
  res.json(await inviteService.listInvites(req.customData, { configId, datasetId }));
};

export const deleteInvite = async (req: Request, res: Response) => {
  await inviteService.withdrawInvite(req.customData, req.params['inviteId']! as string);
  res.sendStatus(StatusCodes.NO_CONTENT);
};
