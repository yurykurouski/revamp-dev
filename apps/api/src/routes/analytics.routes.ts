import { Router, Request, Response, NextFunction } from 'express';
import { getAnalyticsOverview } from '../services/analytics.service.js';

const router = Router();

// GET /analytics/overview - The studio's own counts, for every role (REV-196). Read only
router.get('/overview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ success: true, data: await getAnalyticsOverview(req.tenant!) });
  } catch (error) {
    next(error);
  }
});

export default router;
