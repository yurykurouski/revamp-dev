import { Request, Response, NextFunction } from 'express';
import { MvpVersionParamsSchema } from '@revamp/validation';
import { MvpService } from '../services/mvp.service.js';

export const listProviders = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ success: true, data: await MvpService.listProviders() });
  } catch (error) {
    next(error);
  }
};

export const generateMvp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await MvpService.generate(req.tenant!, req.body);
    res.status(202).json({
      success: true,
      message: 'MVP generation enqueued successfully',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const getMvp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const project = await MvpService.findMvp(req.tenant!, req.params['id'] || '');
    res.status(200).json({
      success: true,
      data: project,
    });
  } catch (error) {
    next(error);
  }
};

export const previewMvp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slug = req.params['slug'] || '';
    res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline' data: https:;");
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.redirect(await MvpService.previewUrl(slug));
  } catch (error) {
    next(error);
  }
};

/** The answer of a page change: its result and the MVP as saved after it */
const sendPageChange = (
  res: Response,
  { result, mvp }: Awaited<ReturnType<typeof MvpService.changePage>>,
) => {
  res.status(200).json({
    success: true,
    message: result.applied
      ? 'Change applied; the published MVP was re-published'
      : 'Nothing was changed',
    data: { ...result, mvp },
  });
};

export const changeMvp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendPageChange(res, await MvpService.changePage(req.tenant!, req.params['id'] || '', req.body));
  } catch (error) {
    next(error);
  }
};

export const updateMvpTokens = async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendPageChange(
      res,
      await MvpService.updateTokens(req.tenant!, req.params['id'] || '', req.body),
    );
  } catch (error) {
    next(error);
  }
};

export const restoreMvpVersion = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // A ZodError answers 400 VALIDATION_ERROR through the error handler
    const { n } = MvpVersionParamsSchema.parse({ n: req.params['n'] });
    sendPageChange(res, await MvpService.restoreVersion(req.tenant!, req.params['id'] || '', n));
  } catch (error) {
    next(error);
  }
};
