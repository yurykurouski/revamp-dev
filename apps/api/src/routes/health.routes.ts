import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { redisStatus } from '../queues/connection.js';

const router = Router();

router.get('/health', async (_req: Request, res: Response) => {
  const mongoState = mongoose.connection.readyState;
  const mongoStatus =
    mongoState === 1 ? 'connected' : mongoState === 2 ? 'connecting' : 'disconnected';
  const status = redisStatus();
  const redisState = status === 'ready' || status === 'connect' ? 'connected' : status;
  // A container that can't reach its database must fail the Docker HEALTHCHECK (REV-66)
  const healthy = mongoStatus === 'connected' && redisState === 'connected';

  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    // REV-276: the deploy's public check compares this with the commit it deployed (compose sets RELEASE from IMAGE_TAG)
    release: process.env.RELEASE || 'unknown',
    services: {
      api: 'healthy',
      mongodb: mongoStatus,
      redis: redisState,
    },
  });
});

export default router;
