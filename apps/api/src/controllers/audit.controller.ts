import { Request, Response, NextFunction } from 'express';
import { AuditService } from '../services/audit.service.js';

export const triggerAudit = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await AuditService.triggerAudit(req.tenant!, req.body.leadId);
    res.status(202).json({
      success: true,
      message: 'Audit job queued',
      data,
    });
  } catch (error) {
    next(error);
  }
};

export const getAudit = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const audit = await AuditService.getAudit(req.tenant!, req.params['id']);
    res.status(200).json({
      success: true,
      data: audit,
    });
  } catch (error) {
    next(error);
  }
};
