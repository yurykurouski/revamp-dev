import { useCallback, useEffect, useRef, useState } from 'react';
import type { ISenderView } from '@revamp/shared-types';
import type { IAuditDetail, IEmailDraft, ILeadItem } from '../api/client.js';
import {
  auditSummarySentence,
  EmailTemplateContext,
  renderEmailDraft,
  renderEmailTemplate,
} from '../utils/emailTemplate.js';
import {
  STANDARDS_CHECK_EMAIL_LABEL,
  hasStandardsOffer,
  standardsNotMeasured,
} from '../utils/offer.js';

export interface EmailDraftFields {
  subject: string;
  preheader: string;
  body: string;
}

export interface EmailDraft extends EmailDraftFields {
  setSubject: (subject: string) => void;
  setPreheader: (preheader: string) => void;
  setBody: (body: string) => void;
  /** Appends a `{{variable}}` tag to the body */
  insertTag: (tag: string) => void;
  /** A text with the lead's values in place of its `{{variables}}`, as the recipient sees it */
  renderText: (text: string) => string;
  /** The draft as the preview shows it, with its variables substituted (REV-72) */
  rendered: () => IEmailDraft;
  /** How many times the operator changed a field (REV-196); 0 while the draft is as it was opened, so nothing is saved for it */
  editCount: number;
}

/**
 * Who signs the default draft: the studio's sender name, else the studio's organization name, else nobody (REV-223).
 * The platform never signs.
 */
export function draftSignerName(
  sender: ISenderView | undefined,
  organizationName: string | undefined,
): string | undefined {
  if (sender?.configured && sender.name) return sender.name;
  const org = organizationName?.trim();
  return org || undefined;
}

/** The draft's sign-off, in the draft's own language (English) */
export function draftSignOff(signerName?: string): string {
  return signerName ? `Best regards,\n${signerName}` : 'Best regards';
}

/**
 * The default draft for a lead whose offer is SEO and web-standards fixes (REV-124): the checks its site fails, from the
 * audit, and the score with and without the fixes when both were read. No demo link, and no word about a redesign or a
 * prototype, because there is none.
 */
export function standardsEmailDraft(lead: ILeadItem, signerName?: string): EmailDraftFields {
  const standards = lead.offer?.standards;
  // Nothing was measured: the draft claims nothing about the site's standards
  if (standardsNotMeasured(standards)) {
    return {
      subject: `SEO and web standards for ${lead.businessName}`,
      preheader: `About the SEO and web standards of ${lead.domain}`,
      body: `Hello,

We would be glad to help with the SEO and web standards of your website ${lead.domain}: HTTPS, mobile viewport, title and description, headings, favicon, structured data and sharing tags.

We would love to hear from you.
${draftSignOff(signerName)}`,
    };
  }
  const failed = standards?.failed ?? [];
  const { scoreBefore, scoreAfter } = standards ?? {};
  const scores =
    scoreBefore !== undefined && scoreAfter !== undefined && scoreAfter > scoreBefore
      ? `Your site scores ${scoreBefore}/100 on these checks; with the fixes we prepared it would score ${scoreAfter}/100.`
      : scoreBefore !== undefined
        ? `Your site scores ${scoreBefore}/100 on these checks.`
        : '';
  const findings = failed.length
    ? `The checks it does not pass:\n${failed.map((c) => `- ${STANDARDS_CHECK_EMAIL_LABEL[c]}`).join('\n')}\n\n${scores}`.trim()
    : `It passes every one of the web-standards checks we ran. ${scores}`.trim();
  return {
    subject: `A few SEO and web-standards fixes for ${lead.businessName}`,
    preheader: `The SEO and web-standards checks of ${lead.domain}`,
    body: `Hello,

We took a look at the SEO and web standards of your website ${lead.domain}, with an automated check of its basics: HTTPS, mobile viewport, title and description, headings, favicon, structured data and sharing tags.

${findings}

We would love to hear from you, and are glad to make these fixes for you.
${draftSignOff(signerName)}`,
  };
}

/**
 * The default outreach draft; it is copy for the business owner, so it is not tied to the operator's UI
 * language. It describes the prototype neutrally, so it fits a rebuild of the original page and an older
 * template MVP alike, and makes no claim the prototype or the audit does not back (REV-128): measured
 * values come from the audit only, and a value not measured is left out. The studio sending it signs it and the
 * platform never does: no platform name appears in it (REV-223).
 */
export function defaultEmailDraft(
  lead: ILeadItem,
  audit?: IAuditDetail | null,
  signerName?: string,
): EmailDraftFields {
  if (hasStandardsOffer(lead)) return standardsEmailDraft(lead, signerName);
  return {
    subject: `A prototype of an updated website for ${lead.businessName}`,
    preheader: `We built an interactive prototype of your updated website${lead.city ? ` for ${lead.city}` : ''}`,
    body: `Hello,

${auditSummarySentence(lead.domain, audit?.lcpSeconds)}

To show how your site could look, we built a prototype of your updated website:
👉 {{demoUrl}}

We would love to hear your feedback!
${draftSignOff(signerName)}`,
  };
}

/**
 * The operator's outreach draft for one lead (REV-77). It lives in the lead review rather than in the
 * editor, so moving between the review steps keeps unsaved edits and the action bar approves what the
 * editor shows. The default body follows the signer (REV-223) for as long as the operator has not changed it.
 * It starts from the draft saved on the lead (REV-196) when there is one; a restored body counts as edited, so the
 * signer-following default never overwrites it.
 */
export function useEmailDraft(
  lead: ILeadItem,
  audit?: IAuditDetail | null,
  signerName?: string,
): EmailDraft {
  const [initial] = useState(() => {
    const fallback = defaultEmailDraft(lead, audit, signerName);
    const saved = lead.outreachDraft;
    return {
      fallback,
      start: saved
        ? { subject: saved.subject, preheader: saved.preheader ?? '', body: saved.body }
        : fallback,
    };
  });
  const [subject, setSubjectState] = useState(initial.start.subject);
  const [preheader, setPreheaderState] = useState(initial.start.preheader);
  const [body, setBodyState] = useState(initial.start.body);
  const [editCount, setEditCount] = useState(0);
  // Only the operator's own changes count as edits; the signer-following default below writes the body directly
  const setSubject = useCallback((value: string) => {
    setSubjectState(value);
    setEditCount((n) => n + 1);
  }, []);
  const setPreheader = useCallback((value: string) => {
    setPreheaderState(value);
    setEditCount((n) => n + 1);
  }, []);
  const setBody = useCallback((value: string) => {
    setBodyState(value);
    setEditCount((n) => n + 1);
  }, []);

  // The body counts as untouched while it equals the last default written; any edit ends the following
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const lastDefault = useRef(initial.fallback.body);
  useEffect(() => {
    const next = defaultEmailDraft(lead, audit, signerName).body;
    if (bodyRef.current === lastDefault.current && next !== lastDefault.current) {
      lastDefault.current = next;
      setBodyState(next);
    }
    // Only a new signer re-derives the default; the lead and audit are read as they are at that moment
  }, [signerName]);

  const context: EmailTemplateContext = {
    businessName: lead.businessName,
    city: lead.city,
    demoUrl: lead.previewUrl,
    score: lead.totalScore,
    lcpSeconds: audit?.lcpSeconds,
    criticalFlaws: audit?.criticalFlaws,
  };

  const insertTag = useCallback((tag: string) => {
    setBodyState((prev) => `${prev} ${tag}`);
    setEditCount((n) => n + 1);
  }, []);

  return {
    subject,
    preheader,
    body,
    setSubject,
    setPreheader,
    setBody,
    insertTag,
    editCount,
    renderText: (text) => renderEmailTemplate(text, context),
    rendered: () => renderEmailDraft({ subject, preheader, body }, context),
  };
}
