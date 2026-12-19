// REV-178: the compile-time link between each response schema and its `@revamp/shared-types` interface. `tsc` fails
// here when an interface and its schema drift apart, so the OpenAPI document cannot describe a shape the API no
// longer sends. `Serialized<T>` turns every `Date` into its ISO string, the wire form.
import type { z } from 'zod';
import type {
  IApiError,
  IApiErrorResponse,
  IAudit,
  IAuditScores,
  IAuthContext,
  IAuthSession,
  IDiscoveryCandidate,
  IDiscoveryImportResult,
  IDiscoveryJobStatus,
  IInterest,
  IInterestDemand,
  IInvitation,
  IInvitationPreview,
  ILead,
  ILeadStats,
  ILlmProvidersResponse,
  ILot,
  IMaskedLot,
  IMeasurementError,
  IMvpCompletenessSummary,
  IMvpPageVersion,
  IMvpProject,
  IOrganizationMembers,
  IOwnerAuditSummary,
  IOwnerCaptchaConfig,
  IOwnerCheckCreated,
  IOwnerCheckView,
  IOwnerConfirmationRecorded,
  IOwnerPreviewView,
  IOwnerWithdrawalView,
  IPlatformEmailView,
  IPrivacyEraseResult,
  IPrivacyExport,
  IPrivacyLookup,
  IPlatformScan,
  IReleaseSchedule,
  IReservationView,
  IReserveLotResponse,
  IReverseGeocodeResult,
  ISimulationReport,
  ISimulationRuleMetrics,
  ISimulationScenario,
  IWebVitals,
  IEmailTestJobResult,
  IOutboxView,
  IAnalyticsOverview,
  IOutreachDraftSaved,
  ISenderView,
  ICreatedInvitation,
  LeadStatus,
  NicheType,
  OrganizationRole,
  OwnerRequestStatus,
  LotStatus,
  Serialized,
} from '@revamp/shared-types';
import type * as W from './index.js';

type Infer<S extends z.ZodType> = z.infer<S>;
/** `true` only when each type is assignable to the other (optional `x?` and `x: T | undefined` count as equal) */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** Compiles only for `true`: a drifted pair shows up as "false is not assignable to true" at its line */
const linked = <T extends true>(): T => true as T;

// --- Pairs that match exactly --------------------------------------------------------------------------------------
linked<Same<Serialized<IAuthContext>, Infer<typeof W.AuthContextWireSchema>>>();
linked<Same<Serialized<IAuthSession>, Infer<typeof W.AuthSessionWireSchema>>>();
linked<Same<Serialized<ILeadStats>, Infer<typeof W.LeadStatsWireSchema>>>();
linked<Same<OrganizationRole, Infer<typeof W.RoleWireSchema>>>();
linked<Same<LeadStatus, Infer<typeof W.LeadStatusWireSchema>>>();
linked<Same<NicheType, Infer<typeof W.NicheWireSchema>>>();
linked<Same<OwnerRequestStatus, Infer<typeof W.OwnerRequestStatusWireSchema>>>();
linked<Same<LotStatus, Infer<typeof W.LotStatusWireSchema>>>();
linked<Same<Serialized<IInvitation>, Infer<typeof W.InvitationWireSchema>>>();
linked<Same<Serialized<ICreatedInvitation>, Infer<typeof W.CreatedInvitationWireSchema>>>();
linked<Same<Serialized<IInvitationPreview>, Infer<typeof W.InvitationPreviewWireSchema>>>();
linked<Same<Serialized<IOrganizationMembers>, Infer<typeof W.OrganizationMembersWireSchema>>>();
linked<Same<Serialized<IAuditScores>, Infer<typeof W.AuditScoresWireSchema>>>();
linked<Same<Serialized<IWebVitals>, Infer<typeof W.WebVitalsWireSchema>>>();
linked<Same<Serialized<IMeasurementError>, Infer<typeof W.MeasurementErrorWireSchema>>>();
linked<Same<Serialized<IOwnerAuditSummary>, Infer<typeof W.OwnerAuditSummaryWireSchema>>>();
linked<Same<Serialized<IOwnerPreviewView>, Infer<typeof W.OwnerPreviewViewWireSchema>>>();
linked<Same<Serialized<IOwnerCheckView>, Infer<typeof W.OwnerCheckViewWireSchema>>>();
linked<Same<Serialized<IOwnerCheckCreated>, Infer<typeof W.OwnerCheckCreatedWireSchema>>>();
linked<Same<Serialized<IOwnerCaptchaConfig>, Infer<typeof W.OwnerCaptchaConfigWireSchema>>>();
linked<
  Same<Serialized<IOwnerConfirmationRecorded>, Infer<typeof W.OwnerConfirmationRecordedWireSchema>>
>();
linked<Same<Serialized<IOwnerWithdrawalView>, Infer<typeof W.OwnerWithdrawalViewWireSchema>>>();
linked<Same<Serialized<ISenderView>, Infer<typeof W.SenderViewWireSchema>>>();
linked<Same<Serialized<IOutboxView>, Infer<typeof W.OutboxViewWireSchema>>>();
linked<Same<Serialized<IAnalyticsOverview>, Infer<typeof W.AnalyticsOverviewWireSchema>>>();
linked<Same<Serialized<IOutreachDraftSaved>, Infer<typeof W.OutreachDraftSavedWireSchema>>>();
linked<Same<Serialized<IEmailTestJobResult>, Infer<typeof W.TestEmailResultWireSchema>>>();
linked<Same<Serialized<IPlatformEmailView>, Infer<typeof W.PlatformEmailWireSchema>>>();
linked<Same<Serialized<IPrivacyLookup>, Infer<typeof W.PrivacyLookupWireSchema>>>();
linked<Same<Serialized<IPrivacyExport>, Infer<typeof W.PrivacyExportWireSchema>>>();
linked<Same<Serialized<IPrivacyEraseResult>, Infer<typeof W.PrivacyEraseResultWireSchema>>>();
linked<Same<Serialized<IMvpPageVersion>, Infer<typeof W.MvpPageVersionWireSchema>>>();
linked<Same<Serialized<ILlmProvidersResponse>, Infer<typeof W.LlmProvidersResponseWireSchema>>>();
linked<Same<Serialized<IMaskedLot>, Infer<typeof W.MaskedLotWireSchema>>>();
linked<Same<Serialized<IReleaseSchedule>, Infer<typeof W.ReleaseScheduleWireSchema>>>();
linked<Same<Serialized<IReserveLotResponse>, Infer<typeof W.ReservationCreatedWireSchema>>>();
linked<Same<Serialized<IReservationView>, Infer<typeof W.ReservationWireSchema>>>();
linked<Same<Serialized<IInterest>, Infer<typeof W.InterestWireSchema>>>();
linked<Same<Serialized<IInterestDemand>, Infer<typeof W.InterestDemandWireSchema>>>();
linked<Same<Serialized<ISimulationRuleMetrics>, Infer<typeof W.SimulationRuleMetricsWireSchema>>>();
linked<Same<Serialized<ISimulationScenario>, Infer<typeof W.SimulationScenarioWireSchema>>>();
linked<Same<Serialized<ISimulationReport>, Infer<typeof W.SimulationReportWireSchema>>>();
linked<Same<Serialized<IDiscoveryImportResult>, Infer<typeof W.DiscoveryImportResultWireSchema>>>();
linked<Same<Serialized<IReverseGeocodeResult>, Infer<typeof W.ReverseGeocodeResultWireSchema>>>();

// Exception: `IApiError.details` is `unknown` (any `AppError` may carry anything); every route that sends details sends
// an object, which is what the document promises, so the schema narrows it to a record
type ErrorWire = Omit<IApiErrorResponse, 'error'> & {
  error: Omit<IApiError, 'details'> & { details?: Record<string, unknown> };
};
linked<Same<ErrorWire, Infer<typeof W.ErrorResponseWireSchema>>>();

// --- Genuine differences, each with its reason; the rest of the pair is still compared ------------------------------

/** Compares two types except for the listed keys */
type SameExcept<A, B, K extends PropertyKey> = Same<Omit<A, K>, Omit<B, K>>;

// MvpCompletenessSummary: `criticalIssues` is `CompletenessField[]`, a union of field names the document does not list
linked<
  SameExcept<
    Serialized<IMvpCompletenessSummary>,
    Infer<typeof W.MvpCompletenessSummaryWireSchema>,
    'criticalIssues'
  >
>();

// Lot: `live` is the database flag behind the one-live-lot index; the API sends it, the interface does not declare it.
linked<SameExcept<Serialized<ILot>, Infer<typeof W.LotWireSchema>, 'live'>>();

// Lead: `id` is the alias of `_id` that the lead model adds when it serializes a document (REV-215)
linked<SameExcept<Serialized<ILead>, Infer<typeof W.LeadWireSchema>, 'id'>>();

// PlatformScan: the scan routes send the model's `cityKey` and `requestedBy` (REV-215)
linked<
  SameExcept<
    Serialized<IPlatformScan>,
    Infer<typeof W.PlatformScanWireSchema>,
    'cityKey' | 'requestedBy'
  >
>();

// DiscoveryCandidate: `assessment` is `ISiteAssessment` (a union of two shapes); the document summarises it as an object
linked<
  SameExcept<
    Serialized<IDiscoveryCandidate>,
    Infer<typeof W.DiscoveryCandidateWireSchema>,
    'assessment'
  >
>();

// DiscoveryJobStatus: `params` is the queued search (`IDiscoveryJobData`, a job payload the document summarises) and
// `result` carries the candidates, whose `assessment` is summarised as above
linked<
  SameExcept<
    Serialized<IDiscoveryJobStatus>,
    Infer<typeof W.DiscoveryJobStatusWireSchema>,
    'params' | 'result'
  >
>();

// Audit: the nested measurement objects are summarised as free-form objects (their full shape is in
// database-expertise.md §4.2), and the interface requires five keys that a QUEUED or PROCESSING audit does not carry yet
type AuditSummarised =
  | 'standardsChecks' // IStandardsChecks
  | 'a11ySummary' // IA11ySummary
  | 'siteEra' // ISiteEra
  | 'axeViolations' // IAxeViolation[]
  | 'designCritique' // IDesignCritique (also required by the interface; absent until the critique ran)
  | 'extractedBrandTokens' // IExtractedBrandTokens (also required by the interface; absent until the crawl ran)
  | 'extractedContacts' // IExtractedContacts
  | 'extractedContent' // ISiteContent
  | 'siteComplexity' // ISiteComplexity
  | 'scores' // required by the interface; absent until the audit measured something
  | 'webVitals' // required by the interface; absent until the page was measured
  | 'screenshotUrls' // required by the interface; absent until the screenshots were taken
  | 'id' // the alias of `_id` the audit model adds when it serializes a document (REV-215)
  | 'updatedAt'; // the model's timestamp; the interface does not declare it (REV-215)
linked<SameExcept<Serialized<IAudit>, Infer<typeof W.AuditWireSchema>, AuditSummarised>>();

// MvpProject: the nested reports and the theme are summarised as free-form objects (`IMvpCompletenessReport`,
// `IMvpStandards`, `IMvpPerformance`, `IMvpTheme`, `IMvpGroundingFlag[]`); `versions` and `controls` are compared
type MvpSummarised =
  'completenessReport' | 'standards' | 'performance' | 'theme' | 'controls' | 'grounding' | 'id'; // the alias of `_id` the MVP model adds when it serializes a document (REV-215)
linked<SameExcept<Serialized<IMvpProject>, Infer<typeof W.MvpProjectWireSchema>, MvpSummarised>>();

// LeadListItem: a Lead plus the short MVP completeness summary the list adds (`completeness`, linked above)
linked<
  SameExcept<Serialized<ILead>, Infer<typeof W.LeadListItemWireSchema>, 'completeness' | 'id'>
>();
