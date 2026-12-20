import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { API_ERROR_CODES, LEAD_STATUSES } from '@revamp/shared-types';
import { WIRE_SCHEMAS, wire } from '../../index.js';

// REV-178: response schemas describe the JSON the API sends; the OpenAPI document is generated from them. The link to
// the shared-types interfaces is checked at compile time (shared-types-link.ts, `npm run typecheck`)
/** The 55 component schemas the hand-written reference had (REV-178): the registry keeps every name */
const COMPONENT_NAMES = [
  'FailedRefund',
  'ObjectId',
  'ApiErrorCode',
  'ErrorResponse',
  'Health',
  'Role',
  'AuthContext',
  'AuthSession',
  'AuthSessionEnvelope',
  'Invitation',
  'CreatedInvitation',
  'InvitationPreview',
  'OrganizationMembers',
  'LeadStatus',
  'Niche',
  'Lead',
  'LeadListItem',
  'LeadStats',
  'PlatformAuditRequest',
  'PlatformAudit',
  'LotStatus',
  'Lot',
  'SimulationRuleMetrics',
  'SimulationScenario',
  'SimulationReport',
  'ReleaseSchedule',
  'PlatformScan',
  'ReservationCreated',
  'Reservation',
  'Interest',
  'InterestDemand',
  'MaskedLot',
  'Pagination',
  'Audit',
  'AuditScores',
  'WebVitals',
  'MeasurementError',
  'OwnerRequestStatus',
  'OwnerAuditSummary',
  'OwnerPreviewView',
  'OwnerCheckView',
  'OwnerCheckCreated',
  'OwnerCaptchaConfig',
  'OwnerConfirmationRecorded',
  'OwnerWithdrawalView',
  'PlatformEmail',
  'MvpCompletenessSummary',
  'MvpPageVersion',
  'MvpProject',
  'LlmProvidersResponse',
  'ApprovalResult',
  'DiscoveryCandidate',
  'DiscoveryJobStatus',
  'DiscoveryImportResult',
  'ReverseGeocodeResult',
];

describe('response (wire) schemas', () => {
  it('has a component for every schema name of the reference, and no other', () => {
    expect(Object.keys(WIRE_SCHEMAS).sort()).toEqual([...COMPONENT_NAMES].sort());
    expect(COMPONENT_NAMES).toHaveLength(55);
  });

  it('converts every component to an OpenAPI 3.0 schema', () => {
    for (const [id, schema] of Object.entries(WIRE_SCHEMAS)) {
      const json = z.toJSONSchema(schema, {
        target: 'openapi-3.0',
        io: 'input',
        unrepresentable: 'any',
      });
      expect(
        Object.keys(json).filter((key) => key !== '$schema'),
        id,
      ).not.toEqual([]);
    }
  });

  it('takes enums from shared-types, so they cannot drift', () => {
    expect(WIRE_SCHEMAS.ApiErrorCode.options).toEqual([...API_ERROR_CODES]);
    expect(WIRE_SCHEMAS.LeadStatus.options).toEqual([...LEAD_STATUSES]);
  });

  it('accepts a real error answer and refuses a success flag on it', () => {
    const answer = { success: false, error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found' } };
    expect(WIRE_SCHEMAS.ErrorResponse.safeParse(answer).success).toBe(true);
    expect(WIRE_SCHEMAS.ErrorResponse.safeParse({ ...answer, success: true }).success).toBe(false);
    expect(
      WIRE_SCHEMAS.ErrorResponse.safeParse({
        success: false,
        error: { code: 'NOPE', message: 'x' },
      }).success,
    ).toBe(false);
  });

  it('accepts a 24-character ObjectId and nothing else', () => {
    expect(WIRE_SCHEMAS.ObjectId.safeParse('6740a1f09d4e5a0012ab35aa').success).toBe(true);
    expect(WIRE_SCHEMAS.ObjectId.safeParse('6740a1f09d4e5a0012ab35a').success).toBe(false);
    expect(WIRE_SCHEMAS.ObjectId.safeParse('g740a1f09d4e5a0012ab35aa').success).toBe(false);
  });

  describe('shapes', () => {
    const lead = {
      _id: '6740a1f09d4e5a0012ab35aa',
      businessName: 'Smile Dental Clinic',
      originalUrl: 'https://smile-dental.example',
      domain: 'smile-dental.example',
      niche: 'dental',
      status: 'NEEDS_APPROVAL',
      tags: [],
      createdAt: '2026-11-22T10:20:00.000Z',
      updatedAt: '2026-11-22T10:31:12.000Z',
    };

    it('Lead takes the fields a lead has and refuses an unknown niche or status', () => {
      expect(WIRE_SCHEMAS.Lead.safeParse(lead).success).toBe(true);
      expect(WIRE_SCHEMAS.Lead.safeParse({ ...lead, niche: 'plumbing' }).success).toBe(false);
      expect(WIRE_SCHEMAS.Lead.safeParse({ ...lead, status: 'DONE' }).success).toBe(false);
      expect(WIRE_SCHEMAS.Lead.safeParse({ ...lead, createdAt: 'yesterday' }).success).toBe(false);
    });

    it('LeadListItem is a Lead with the completeness summary of the list', () => {
      const withSummary = {
        ...lead,
        completeness: {
          status: 'verified',
          score: 92,
          hasCriticalIssues: false,
          criticalIssues: [],
        },
      };
      expect(WIRE_SCHEMAS.LeadListItem.safeParse(withSummary).success).toBe(true);
      expect(WIRE_SCHEMAS.LeadListItem.safeParse(lead).success).toBe(true);
      expect(WIRE_SCHEMAS.LeadListItem.safeParse({ ...lead, _id: 'x' }).success).toBe(false);
    });

    it('MeasurementError needs both of its fields (the interface requires them)', () => {
      expect(
        WIRE_SCHEMAS.MeasurementError.safeParse({ measurement: 'design', message: 'timed out' })
          .success,
      ).toBe(true);
      expect(WIRE_SCHEMAS.MeasurementError.safeParse({ measurement: 'design' }).success).toBe(
        false,
      );
    });

    it('MaskedLot is strict: a field that names the business fails the parse', () => {
      const masked = {
        id: '6740a1f09d4e5a0012ab35aa',
        niche: 'dental',
        city: 'Vilnius',
        band: 'A',
        priceCents: 4900,
        currency: 'EUR',
        releaseAt: '2026-12-01T09:00:00.000Z',
        signals: [{ signal: 'siteEra', level: 'high' }],
        verifiedOwnerRequest: false,
        offer: 'redesign',
      };
      expect(WIRE_SCHEMAS.MaskedLot.safeParse(masked).success).toBe(true);
      expect(WIRE_SCHEMAS.MaskedLot.safeParse({ ...masked, domain: 'smile.example' }).success).toBe(
        false,
      );
    });

    it('Audit documents a queued audit that has measured nothing yet', () => {
      const queued = {
        _id: '6740a1f09d4e5a0012ab35ab',
        status: 'QUEUED',
        createdAt: '2026-11-22T10:20:00.000Z',
        updatedAt: '2026-11-22T10:20:00.000Z',
      };
      expect(WIRE_SCHEMAS.Audit.safeParse(queued).success).toBe(true);
    });

    it('OwnerCheckCreated is the owner check plus the one-time view token', () => {
      const created = WIRE_SCHEMAS.OwnerCheckCreated.shape;
      expect(Object.keys(created)).toContain('viewToken');
      expect(Object.keys(created)).toContain('audit');
    });
  });

  describe('helpers', () => {
    it('dateTime accepts an ISO date-time and refuses other text', () => {
      expect(wire.dateTime().safeParse('2026-11-22T10:15:00.000Z').success).toBe(true);
      expect(wire.dateTime().safeParse('tomorrow').success).toBe(false);
    });

    it('integer is written as type integer without safe-integer bounds', () => {
      const json = z.toJSONSchema(wire.integer().min(0), { target: 'openapi-3.0', io: 'input' });
      expect(json).toMatchObject({ type: 'integer', minimum: 0 });
      expect(json).not.toHaveProperty('maximum');
    });

    it('envelope wraps data and optionally a message', () => {
      const plain = wire.envelope(z.string());
      expect(plain.safeParse({ success: true, data: 'x' }).success).toBe(true);
      expect(plain.safeParse({ success: false, data: 'x' }).success).toBe(false);
      const withMessage = wire.envelope(z.string(), { message: true });
      expect(withMessage.safeParse({ success: true, message: 'ok', data: 'x' }).success).toBe(true);
    });

    it('pagedEnvelope and totalEnvelope add their counters', () => {
      const pagination = z.object({ total: wire.integer() });
      const paged = wire.pagedEnvelope(z.array(z.string()), pagination);
      expect(
        paged.safeParse({ success: true, data: ['a'], pagination: { total: 1 } }).success,
      ).toBe(true);
      expect(paged.safeParse({ success: true, data: ['a'] }).success).toBe(false);
      const totalled = wire.totalEnvelope(z.array(z.string()));
      expect(totalled.safeParse({ success: true, data: [], total: 0 }).success).toBe(true);
      expect(totalled.safeParse({ success: true, data: [] }).success).toBe(false);
    });
  });
});
