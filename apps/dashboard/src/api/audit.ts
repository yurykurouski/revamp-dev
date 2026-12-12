import type {
  IAudit,
  ICriticalFlaw,
  IMeasurementError,
  IStandardsChecks,
  Serialized,
} from '@revamp/shared-types';
import { API_BASE_URL, authFetch, readDataOrThrow } from './http.js';

/**
 * An audit as the inspector shows it. Values the audit did not measure stay undefined, so the UI
 * shows them as missing instead of a made-up number (REV-45).
 */
export interface IAuditDetail {
  id: string;
  /** Absent when the audit was run by the platform, not by a lead (REV-232) */
  leadId?: string;
  desktopScreenshotUrl?: string;
  mobileScreenshotUrl?: string;
  /** Full-page captures of the original site; absent for audits made before REV-21 */
  desktopFullScreenshotUrl?: string;
  mobileFullScreenshotUrl?: string;
  lcpSeconds?: number;
  /** Cumulative layout shift as measured; undefined when not measured (REV-119) */
  cls?: number;
  a11yScore?: number;
  a11yViolationsCount?: number;
  visualHierarchyRating?: number;
  mobileFriendlinessRating?: number;
  criticalFlaws: ICriticalFlaw[];
  quickWins: string[];
  colorPalette: {
    primary?: string;
    secondary?: string;
    accent?: string;
  };
  /** Services the crawler found on the original site; undefined when it did not extract them (REV-81) */
  originalServiceCount?: number;
  /** Measurements the audit could not take; their values are undefined and the total is partial (REV-100) */
  measurementErrors: Serialized<IMeasurementError>[];
  /** The design critique is the worker's template, not the Vision model's; its ratings are undefined (REV-101) */
  designCritiqueFallback: boolean;
  /** The original site's standards and SEO checks; undefined when they were not measured (REV-118) */
  standardsChecks?: IStandardsChecks;
  /** Their score as the audit stored it */
  standardsScore?: number;
}

/**
 * An audit as `GET /audits/:id` returns it (REV-67). A queued or failed audit has not filled in its
 * sections yet, so everything is optional.
 */
export type IServerAudit = Partial<Serialized<IAudit>>;

/** Maps an audit from the API, keeping unmeasured values undefined */
export const mapServerAudit = (a: IServerAudit, auditId: string): IAuditDetail => {
  const measurementErrors = a.measurementErrors ?? [];
  // A templated critique carries made-up ratings; only its flaws and quick wins are shown (REV-101)
  const designCritiqueFallback = measurementErrors.some(
    (failure) => failure.measurement === 'design',
  );
  return {
    id: a._id || auditId,
    leadId: a.leadId,
    desktopScreenshotUrl: a.screenshotUrls?.desktopOriginal || undefined,
    mobileScreenshotUrl: a.screenshotUrls?.mobileOriginal || undefined,
    desktopFullScreenshotUrl: a.screenshotUrls?.desktopFull || undefined,
    mobileFullScreenshotUrl: a.screenshotUrls?.mobileFull || undefined,
    // webVitals.lcp is in milliseconds
    lcpSeconds: a.webVitals?.lcp != null ? a.webVitals.lcp / 1000 : undefined,
    cls: a.webVitals?.cls ?? undefined,
    a11yScore: a.scores?.accessibility ?? undefined,
    a11yViolationsCount: a.a11ySummary?.violationsCount ?? undefined,
    visualHierarchyRating: designCritiqueFallback
      ? undefined
      : (a.designCritique?.visualHierarchyRating ?? undefined),
    mobileFriendlinessRating: designCritiqueFallback
      ? undefined
      : (a.designCritique?.mobileFriendlinessRating ?? undefined),
    criticalFlaws: a.designCritique?.criticalFlaws ?? [],
    quickWins: a.designCritique?.quickWins ?? [],
    colorPalette: {
      primary: a.extractedBrandTokens?.primaryColor || undefined,
      secondary: a.extractedBrandTokens?.secondaryColor || undefined,
      accent: a.extractedBrandTokens?.accentColor || undefined,
    },
    originalServiceCount:
      a.extractedServices?.length ?? a.extractedContent?.serviceItems?.length ?? undefined,
    measurementErrors,
    designCritiqueFallback,
    standardsChecks: a.standardsChecks ?? undefined,
    standardsScore: a.scores?.standards ?? undefined,
  };
};

export const auditApi = {
  /** Audit diagnostics and critique details for the side-by-side inspector */
  async getAudit(auditId: string): Promise<IAuditDetail> {
    const res = await authFetch(`${API_BASE_URL}/audits/${encodeURIComponent(auditId)}`);
    return mapServerAudit(await readDataOrThrow<IServerAudit>(res), auditId);
  },
};
