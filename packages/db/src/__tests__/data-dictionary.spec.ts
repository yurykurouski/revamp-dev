import { describe, expect, it } from 'vitest';
import {
  MODELS,
  indexKeyText,
  modelFieldPaths,
  modelIndexes,
  modelReferences,
  undiagrammedReferences,
  undocumentedFields,
  undocumentedIndexes,
} from '../data-dictionary.js';

describe('modelFieldPaths (REV-200)', () => {
  const paths = modelFieldPaths();

  it('lists every collection with nested and subdocument paths', () => {
    expect(Object.keys(paths).sort()).toEqual([
      'analyticsevents',
      'audits',
      'businesses',
      'contactrights',
      'emailcampaigns',
      'interests',
      'invitations',
      'leads',
      'ledgerentries',
      'lotreservations',
      'lots',
      'memberships',
      'mvpprojects',
      'organizations',
      'ownerrequests',
      'platformemails',
      'platformscans',
      'privacyrequests',
      'rightrefunds',
      'schemamigrations',
      'suppressedaddresses',
      'users',
    ]);
    expect(paths.schemamigrations).toEqual(expect.arrayContaining(['appliedAt', 'release']));
    expect(paths.privacyrequests).toEqual(
      expect.arrayContaining([
        'kind',
        'subjectHash',
        'actorUserId',
        'counts.collectionName',
        'erasedIds.ids',
      ]),
    );
    expect(paths.privacyrequests).not.toContain('subject');
    expect(paths.businesses).toEqual(
      expect.arrayContaining(['domain', 'originalUrl', 'businessName', 'niche']),
    );
    expect(paths.leads).toEqual(expect.arrayContaining(['tenantId', 'businessId']));
    expect(paths.audits).toContain('businessId');
    expect(paths.invitations).toEqual(
      expect.arrayContaining(['tokenHash', 'expiresAt', 'acceptedAt', 'revokedAt', 'role']),
    );
    expect(paths.users).toEqual(expect.arrayContaining(['email', 'passwordHash']));
    expect(paths.memberships).toEqual(expect.arrayContaining(['userId', 'organizationId', 'role']));
    expect(paths.audits).toEqual(
      expect.arrayContaining([
        'scores.total',
        'standardsChecks.https',
        'a11ySummary.criticalViolations',
        'a11ySummary.criticalViolations.impact',
        'measurementErrors.measurement',
      ]),
    );
    expect(paths.emailcampaigns).toEqual(
      expect.arrayContaining(['metrics.openCount', 'trackingToken']),
    );
    expect(paths.mvpprojects).toEqual(expect.arrayContaining(['versions', 'theme']));
  });

  it('leaves out ids, the version key and timestamps', () => {
    for (const list of Object.values(paths)) {
      for (const path of list) expect(path).not.toMatch(/(^|\.)(_id|__v|createdAt|updatedAt)$/);
    }
  });
});

describe('undocumentedFields (REV-200)', () => {
  const paths = {
    leads: ['businessName', 'status'],
    emailcampaigns: ['trackingToken', 'metrics.openCount'],
  };

  it('finds nothing when each field is in backticks in its collection section, nested ones by their last name', () => {
    const md =
      '### 4.1. `leads`\n| `businessName` | `status` |\n### 4.4. `emailcampaigns`\n| `trackingToken` | `metrics` — `openCount` |\n';
    expect(undocumentedFields(md, paths)).toEqual([]);
  });

  it('reports a field missing from its section', () => {
    const md =
      '### 4.1. `leads`\n| `businessName` | `status` |\n### 4.4. `emailcampaigns`\n| `metrics` — `openCount` |\n';
    expect(undocumentedFields(md, paths)).toEqual(['emailcampaigns.trackingToken']);
  });

  it('does not count a field documented only under another collection', () => {
    const md =
      '### 4.1. `leads`\n| `businessName` | `status` | `trackingToken` |\n### 4.4. `emailcampaigns`\n| `metrics` | `openCount` |\n';
    expect(undocumentedFields(md, paths)).toEqual(['emailcampaigns.trackingToken']);
  });

  it('reports every field of a collection without a section, and ignores plain-text mentions', () => {
    const md = '### 4.1. `leads`\nbusinessName and status in plain text\n';
    expect(undocumentedFields(md, paths)).toEqual([
      'leads.businessName',
      'leads.status',
      'emailcampaigns.trackingToken',
      'emailcampaigns.metrics.openCount',
    ]);
  });

  it('ends a section at the next heading of the same or a higher level only', () => {
    const md =
      '### 4.1. `leads`\n#### Details\n`businessName` `status`\n## 5. Other\n### `emailcampaigns`\n`trackingToken` `metrics` `openCount`\n';
    expect(undocumentedFields(md, paths)).toEqual([]);
  });

  it('does not count a nested field whose last name appears only as another value in the section (review I3)', () => {
    const nested = { audits: ['scores.total', 'scores.design', 'measurementErrors.measurement'] };
    const md =
      '### 4.2. `audits`\n| `scores` | `total` |\n| `measurementErrors` | `measurement`: `performance`, `design` |\n';
    expect(undocumentedFields(md, nested)).toEqual(['audits.scores.design']);
  });

  it('counts a nested field named by its full path or next to its parent on the same line', () => {
    const nested = { audits: ['scores.total', 'scores.design', 'webVitals.lcp'] };
    const md = '### `audits`\n`scores.total`\n| `scores` | `design` |\n| `webVitals` | `lcp` |\n';
    expect(undocumentedFields(md, nested)).toEqual([]);
  });
});

describe('model indexes and the data dictionary (REV-180)', () => {
  const indexes = modelIndexes();

  it('lists the 59 declared indexes of the 22 collections', () => {
    expect(Object.keys(indexes)).toHaveLength(22);
    expect(Object.values(indexes).reduce((sum, list) => sum + list.length, 0)).toBe(59);
    expect(indexes.leads).toHaveLength(8);
    expect(indexes.schemamigrations).toEqual([]);
  });

  it('renders a key without spaces and quotes, in key order', () => {
    expect(indexKeyText({ tenantId: 1, status: 1 })).toBe('{tenantId:1,status:1}');
    expect(indexKeyText({ 'confirmation.tokenHash': 1 })).toBe('{confirmation.tokenHash:1}');
    expect(indexKeyText("{ 'preview.status': 1, readyAt: -1 }")).toBe(
      '{preview.status:1,readyAt:-1}',
    );
  });

  const table = (rows: string[]) =>
    [
      '# Doc',
      '',
      '## 5. Other',
      '',
      '## 6. Indexes',
      '',
      '| Collection | Index |',
      '| --- | --- |',
      ...rows,
      '',
      '## 7. Next',
      '| `leads` | `{ tenantId: 1 }` |',
    ].join('\n');
  const declared = {
    leads: [
      { key: { tenantId: 1, status: 1 } as Record<string, 1 | -1>, options: {} },
      { key: { domain: 1 } as Record<string, 1 | -1>, options: {} },
    ],
    audits: [{ key: { status: 1 } as Record<string, 1 | -1>, options: {} }],
  };

  it('accepts indexes listed in the table, with any spacing and quoting', () => {
    const markdown = table([
      "| `leads` | `{ 'tenantId': 1,  status: 1 }`, `{domain:1}` | x |",
      '| `audits` | `{ "status": 1 }` | x |',
    ]);
    expect(undocumentedIndexes(markdown, declared)).toEqual([]);
  });

  it('reports a missing index, one listed under another collection and a reordered key', () => {
    const markdown = table([
      '| `leads` | `{ status: 1, tenantId: 1 }` | x |',
      '| `audits` | `{ domain: 1 }` | x |',
    ]);
    expect(undocumentedIndexes(markdown, declared)).toEqual([
      'leads {tenantId:1,status:1}',
      'leads {domain:1}',
      'audits {status:1}',
    ]);
  });

  it('ignores rows outside section 6', () => {
    // The `{ tenantId: 1 }` row after "## 7." must not count
    expect(
      undocumentedIndexes(table([]), { leads: [{ key: { tenantId: 1 }, options: {} }] }),
    ).toEqual(['leads {tenantId:1}']);
  });

  it('every index of the real models is a key the checker can read', () => {
    for (const list of Object.values(indexes)) {
      for (const index of list) expect(indexKeyText(index.key)).toMatch(/^\{[^{}]+\}$/);
    }
  });
});

describe('references and the ER diagram (REV-180)', () => {
  it('every reference field of the real models names a model of the package', () => {
    const names = new Set(MODELS.map((model) => model.modelName));
    const refs = modelReferences();
    expect(refs.length).toBeGreaterThan(40);
    for (const ref of refs) expect(names.has(ref.split(' -> ')[1] ?? '')).toBe(true);
    expect(refs).toEqual(
      expect.arrayContaining([
        'Business.contactHold.rightId -> ContactRight',
        'OwnerRequest.preview.reusedFromRequestId -> OwnerRequest',
        'LotReservation.rightId -> ContactRight',
      ]),
    );
  });

  const diagram = (lines: string[]) =>
    ['## 5. Schema', '', '```mermaid', 'erDiagram', ...lines, '```', '', '## 6. Indexes'].join(
      '\n',
    );
  const models = [{ modelName: 'Lead', schema: MODELS[0]!.schema }] as unknown as typeof MODELS;

  it('reports every model that is no entity and every reference with no edge', () => {
    const markdown = diagram(['    Business ||--o{ Lead : "businessId"']);
    const missing = undiagrammedReferences(markdown, models);
    expect(missing).toContain('Lead.tenantId -> Organization');
    expect(missing).not.toContain('Lead.businessId -> Business');
    expect(missing).toContain('Lead.ownerRequestId -> OwnerRequest');
    expect(undiagrammedReferences(diagram([]), models)).toContain('Lead');
  });

  it('counts an edge in either order, by the path or its last segment, and a nested path', () => {
    const businessModels = MODELS.filter((model) => model.modelName === 'Business');
    const markdown = diagram([
      '    Business {',
      '        string domain',
      '    }',
      '    Organization ||--o{ Business : "contactHold.tenantId"',
      '    Business }o--o| ContactRight : "rightId"',
    ]);
    expect(undiagrammedReferences(markdown, businessModels)).toEqual([]);
    expect(undiagrammedReferences(diagram([]), businessModels)).toEqual([
      'Business',
      'Business.contactHold.rightId -> ContactRight',
      'Business.contactHold.tenantId -> Organization',
    ]);
  });

  it('needs a line of the entity to itself for a self reference', () => {
    const owner = MODELS.filter((model) => model.modelName === 'OwnerRequest');
    const base = ['    OwnerRequest ||--o{ OwnerRequest : "preview.reusedFromRequestId"'];
    expect(undiagrammedReferences(diagram(base), owner)).not.toContain(
      'OwnerRequest.preview.reusedFromRequestId -> OwnerRequest',
    );
    expect(undiagrammedReferences(diagram([]), owner)).toContain(
      'OwnerRequest.preview.reusedFromRequestId -> OwnerRequest',
    );
  });
});
