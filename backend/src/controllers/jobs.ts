import { Request, Response } from 'express';
import JobService from '../services/JobService';
import StatusCodes from 'http-status-codes';

const jobService = new JobService();

export const postJob = async (req: Request, res: Response) => {
  const { job, joined } = await jobService.createJob(req.customData, req.body);
  res.status(joined ? StatusCodes.OK : StatusCodes.CREATED).json(job);
};

export const getJobs = async (req: Request, res: Response) => {
  const data = await jobService.getJobs(req.customData, req.query['dataset_id'] as string | undefined);
  res.json(data);
};

export const getJobById = async (req: Request, res: Response) => {
  const data = await jobService.getJobById(req.customData, req.params['jobId']! as string);
  res.json(data);
};

export const deleteJobById = async (req: Request, res: Response) => {
  await jobService.deleteJobById(req.customData, req.params['jobId']! as string);
  res.sendStatus(StatusCodes.NO_CONTENT);
};
