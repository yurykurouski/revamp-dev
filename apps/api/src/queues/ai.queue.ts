import { Queue } from 'bullmq';
import { IAiGenerationJobData } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_JOB_OPTIONS, QUEUE_NAMES } from './queue.constants.js';

export const aiGenerationQueue = new Queue<IAiGenerationJobData>(QUEUE_NAMES.AI_GENERATION, {
  connection: redisConnection,
  defaultJobOptions: QUEUE_JOB_OPTIONS[QUEUE_NAMES.AI_GENERATION],
});

export const addAiGenerationJob = async (data: IAiGenerationJobData) => {
  return await aiGenerationQueue.add('generate-content', data);
};
