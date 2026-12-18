import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { OutreachService, invalidId } from '../services/outreach.service.js';
import { saveOutreachDraft } from '../services/outreach-draft.service.js';
import { readSender } from '../services/sender.service.js';

// The caller's studio sender, for every role (REV-221). Reads the caller's own organization only
export const getSender = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json({ success: true, data: await readSender(req.auth!.organizationId) });
  } catch (error) {
    next(error);
  }
};

export const getOutbox = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await OutreachService.getOutbox(req.tenant!, req.params['id'] || '');
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

export const listPending = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pendingLeads = await OutreachService.listPending(req.tenant!);
    res.status(200).json({
      success: true,
      data: pendingLeads,
      total: pendingLeads.length,
    });
  } catch (error) {
    next(error);
  }
};

export const saveDraft = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = req.params['id'] || '';
    if (!mongoose.Types.ObjectId.isValid(id)) throw invalidId();
    res
      .status(200)
      .json({ success: true, data: await saveOutreachDraft(req.tenant!, id, req.body) });
  } catch (error) {
    next(error);
  }
};

export const approveOutreach = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await OutreachService.approve(
      req.tenant!,
      req.auth!.organizationId,
      req.params['id'] || '',
      req.body,
    );
    res.status(200).json({
      success: true,
      message: 'Email approved by operator and queued for sending',
      data: {
        campaignId: result.campaignId,
        leadId: result.leadId,
        jobId: result.jobId,
        status: 'SCHEDULED',
        delayMs: result.delayMs,
        approvedBy: req.body.approvedBy,
        approvedAt: result.approvedAt,
        subject: result.subject,
        preheader: result.preheader,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const rejectOutreach = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = req.params['id'] || '';
    await OutreachService.reject(req.tenant!, id, req.body.reason);
    res.status(200).json({
      success: true,
      message: 'Campaign draft rejected',
      data: {
        campaignId: id,
        leadId: id,
        status: 'REJECTED',
        reason: req.body.reason,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const sendTestEmail = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await OutreachService.sendTest(
      req.tenant!,
      req.auth!.organizationId,
      req.params['id'] || '',
      req.body,
    );
    res.status(200).json({
      success: true,
      message: `Test email simulated for ${req.body.testEmail}`,
      data,
    });
  } catch (error) {
    next(error);
  }
};
