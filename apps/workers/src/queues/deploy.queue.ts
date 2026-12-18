import { Queue, JobsOptions } from 'bullmq';
import { IDeployJobData } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_JOB_OPTIONS, QUEUE_NAMES } from './queue.constants.js';

export const deployQueue = new Queue<IDeployJobData, unknown, string>(QUEUE_NAMES.DEPLOY, {
  connection: redisConnection,
  defaultJobOptions: QUEUE_JOB_OPTIONS[QUEUE_NAMES.DEPLOY],
});

export const addDeployJob = async (data: IDeployJobData, options?: JobsOptions) => {
  return await deployQueue.add('deploy-mvp', data, options);
};
