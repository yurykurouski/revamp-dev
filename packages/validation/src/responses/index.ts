export { ObjectIdWireSchema } from './common.js';
export * as wire from './wire.js';
export * from './system.js';
export * from './auth.js';
export * from './leads.js';
export * from './organization.js';
export * from './audit.js';
export * from './mvp.js';
export * from './platform.js';
export * from './lots.js';
export * from './simulation.js';
export * from './owner.js';
export * from './discovery.js';
export * from './outreach.js';
export * from './privacy.js';

import { ObjectIdWireSchema } from './common.js';
import { ApiErrorCodeWireSchema, ErrorResponseWireSchema, HealthWireSchema } from './system.js';
import {
  RoleWireSchema,
  AuthContextWireSchema,
  AuthSessionWireSchema,
  AuthSessionEnvelopeWireSchema,
} from './auth.js';
import {
  LeadStatusWireSchema,
  NicheWireSchema,
  LeadWireSchema,
  LeadListItemWireSchema,
  LeadStatsWireSchema,
  PaginationWireSchema,
} from './leads.js';
import {
  InvitationWireSchema,
  CreatedInvitationWireSchema,
  InvitationPreviewWireSchema,
  OrganizationMembersWireSchema,
} from './organization.js';
import {
  AuditScoresWireSchema,
  WebVitalsWireSchema,
  MeasurementErrorWireSchema,
  AuditWireSchema,
} from './audit.js';
import {
  MvpCompletenessSummaryWireSchema,
  MvpPageVersionWireSchema,
  MvpProjectWireSchema,
  LlmProvidersResponseWireSchema,
  ApprovalResultWireSchema,
} from './mvp.js';
import {
  PlatformAuditRequestWireSchema,
  PlatformAuditWireSchema,
  FailedRefundWireSchema,
  PlatformScanWireSchema,
  PlatformEmailWireSchema,
} from './platform.js';
import {
  LotStatusWireSchema,
  LotWireSchema,
  MaskedLotWireSchema,
  ReleaseScheduleWireSchema,
  InterestWireSchema,
  InterestDemandWireSchema,
  ReservationCreatedWireSchema,
  ReservationWireSchema,
} from './lots.js';
import {
  SimulationRuleMetricsWireSchema,
  SimulationScenarioWireSchema,
  SimulationReportWireSchema,
} from './simulation.js';
import {
  OwnerRequestStatusWireSchema,
  OwnerAuditSummaryWireSchema,
  OwnerPreviewViewWireSchema,
  OwnerCheckViewWireSchema,
  OwnerCheckCreatedWireSchema,
  OwnerCaptchaConfigWireSchema,
  OwnerConfirmationRecordedWireSchema,
  OwnerWithdrawalViewWireSchema,
} from './owner.js';
import {
  DiscoveryCandidateWireSchema,
  DiscoveryJobStatusWireSchema,
  DiscoveryImportResultWireSchema,
  ReverseGeocodeResultWireSchema,
} from './discovery.js';

/**
 * Every response schema that is a named component of the OpenAPI document (`#/components/schemas/<key>`).
 * The key is the component name; the value is the Zod schema the component is generated from.
 */
export const WIRE_SCHEMAS = {
  ObjectId: ObjectIdWireSchema,
  ApiErrorCode: ApiErrorCodeWireSchema,
  ErrorResponse: ErrorResponseWireSchema,
  Health: HealthWireSchema,
  Role: RoleWireSchema,
  AuthContext: AuthContextWireSchema,
  AuthSession: AuthSessionWireSchema,
  AuthSessionEnvelope: AuthSessionEnvelopeWireSchema,
  LeadStatus: LeadStatusWireSchema,
  Niche: NicheWireSchema,
  Lead: LeadWireSchema,
  LeadListItem: LeadListItemWireSchema,
  LeadStats: LeadStatsWireSchema,
  Pagination: PaginationWireSchema,
  Invitation: InvitationWireSchema,
  CreatedInvitation: CreatedInvitationWireSchema,
  InvitationPreview: InvitationPreviewWireSchema,
  OrganizationMembers: OrganizationMembersWireSchema,
  AuditScores: AuditScoresWireSchema,
  WebVitals: WebVitalsWireSchema,
  MeasurementError: MeasurementErrorWireSchema,
  Audit: AuditWireSchema,
  MvpCompletenessSummary: MvpCompletenessSummaryWireSchema,
  MvpPageVersion: MvpPageVersionWireSchema,
  MvpProject: MvpProjectWireSchema,
  LlmProvidersResponse: LlmProvidersResponseWireSchema,
  ApprovalResult: ApprovalResultWireSchema,
  PlatformAuditRequest: PlatformAuditRequestWireSchema,
  PlatformAudit: PlatformAuditWireSchema,
  FailedRefund: FailedRefundWireSchema,
  PlatformScan: PlatformScanWireSchema,
  PlatformEmail: PlatformEmailWireSchema,
  LotStatus: LotStatusWireSchema,
  Lot: LotWireSchema,
  MaskedLot: MaskedLotWireSchema,
  ReleaseSchedule: ReleaseScheduleWireSchema,
  Interest: InterestWireSchema,
  InterestDemand: InterestDemandWireSchema,
  ReservationCreated: ReservationCreatedWireSchema,
  Reservation: ReservationWireSchema,
  SimulationRuleMetrics: SimulationRuleMetricsWireSchema,
  SimulationScenario: SimulationScenarioWireSchema,
  SimulationReport: SimulationReportWireSchema,
  OwnerRequestStatus: OwnerRequestStatusWireSchema,
  OwnerAuditSummary: OwnerAuditSummaryWireSchema,
  OwnerPreviewView: OwnerPreviewViewWireSchema,
  OwnerCheckView: OwnerCheckViewWireSchema,
  OwnerCheckCreated: OwnerCheckCreatedWireSchema,
  OwnerCaptchaConfig: OwnerCaptchaConfigWireSchema,
  OwnerConfirmationRecorded: OwnerConfirmationRecordedWireSchema,
  OwnerWithdrawalView: OwnerWithdrawalViewWireSchema,
  DiscoveryCandidate: DiscoveryCandidateWireSchema,
  DiscoveryJobStatus: DiscoveryJobStatusWireSchema,
  DiscoveryImportResult: DiscoveryImportResultWireSchema,
  ReverseGeocodeResult: ReverseGeocodeResultWireSchema,
} as const;
