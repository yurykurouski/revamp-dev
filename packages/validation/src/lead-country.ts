// REV-298: the country of a lead, from deterministic data only (a provider's country, an address a parser read, the
// domain's country-code TLD). No model is ever asked, and a country that cannot be told is absent, never guessed.

export const LEAD_COUNTRY_SOURCES = ['discovery', 'address', 'domain'] as const;
export type LeadCountrySource = (typeof LEAD_COUNTRY_SOURCES)[number];

export interface LeadCountry {
  countryCode: string;
  source: LeadCountrySource;
}

/** An ISO 3166-1 alpha-2 code in its stored form (upper case); `UK`, the common wrong spelling of the United Kingdom, becomes `GB` */
export function normalizeCountryCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return undefined;
  return code === 'UK' ? 'GB' : code;
}

/** Country-code TLDs that are sold or used as generic ones: a business on `.io` or `.co` says nothing about its country (`.eu` is not a country) */
const GENERIC_CC_TLDS: ReadonlySet<string> = new Set([
  'eu',
  'io',
  'ai',
  'co',
  'me',
  'tv',
  'cc',
  'ws',
  'fm',
  'to',
  'ly',
  'sh',
  'ac',
  'so',
  'la',
  'vc',
  'nu',
  'tk',
  'ml',
  'ga',
  'cf',
  'gq',
  'gl',
  'ms',
  'mu',
  'tc',
  'vg',
  'cx',
  'dj',
  'gd',
  'ag',
  'bz',
  'ad',
  'ar',
  'ps',
  'pw',
  'tt',
  'wf',
  'yt',
  'su',
]);

/** The country a domain's last label names (`clinic.pl`, `firma.com.pl`, `x.co.uk`), or undefined for a generic TLD or a country-code TLD that is used generically */
export function countryFromDomain(domain: string | null | undefined): string | undefined {
  if (!domain) return undefined;
  const host = domain.trim().toLowerCase().replace(/\.$/, '');
  const label = host.slice(host.lastIndexOf('.') + 1);
  if (label === host || !/^[a-z]{2}$/.test(label) || GENERIC_CC_TLDS.has(label)) return undefined;
  return normalizeCountryCode(label);
}

// Country names as they appear in a business address, in English and the local spelling. Matched as whole words.
const COUNTRY_NAMES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['PL', ['poland', 'polska', 'polen', 'pologne', 'polonia', 'польша']],
  ['LT', ['lithuania', 'lietuva', 'litauen', 'litwa', 'lituanie', 'литва']],
  ['LV', ['latvia', 'latvija', 'łotwa', 'lettland', 'латвия']],
  ['EE', ['estonia', 'eesti', 'estland', 'estonie', 'эстония']],
  ['BY', ['belarus', 'беларусь', 'białoruś', 'baltarusija']],
  ['UA', ['ukraine', 'ukraina', 'україна', 'украина']],
  ['DE', ['germany', 'deutschland', 'niemcy', 'vokietija', 'германия']],
  ['GB', ['united kingdom', 'great britain', 'england']],
  ['FR', ['france', 'francja', 'prancūzija', 'франция']],
  ['IE', ['ireland', 'éire']],
  ['US', ['united states', 'usa']],
];

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const COUNTRY_NAME_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = COUNTRY_NAMES.map(
  ([code, names]) =>
    [
      code,
      new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${names.map(escapeRegex).join('|')})(?![\\p{L}\\p{N}])`,
        'iu',
      ),
    ] as const,
);

// Postal formats no other country shares: Poland's `00-001` (not part of a longer digit run, so Portugal's `1000-001` and a phone
// number do not match) and Lithuania's `LT-01103`; a bare five-digit code is used by many countries and says nothing.
const POSTAL_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['PL', /(?<![\d-])\d{2}-\d{3}(?![\d-])/],
  ['LT', /(?<![\p{L}\p{N}])LT[- ]?\d{5}(?!\d)/iu],
];

/**
 * The country an address names: a country name or a postal format only one country uses. Two different countries in
 * one address are ambiguous, and so is no match at all: both answer undefined.
 */
export function countryFromAddress(address: string | null | undefined): string | undefined {
  if (!address) return undefined;
  const found = new Set<string>();
  for (const [code, pattern] of [...COUNTRY_NAME_PATTERNS, ...POSTAL_PATTERNS]) {
    if (pattern.test(address)) found.add(code);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

export interface LeadCountryInput {
  /** The country the discovery provider gave */
  discoveryCountry?: string | null;
  /** An address a parser read: the discovery listing's or the audit's extracted one */
  address?: string | null;
  /** The lead's canonical domain */
  domain?: string | null;
}

/**
 * The country of a lead, by the first source that has one: the discovery result's country, the address, the domain's
 * country-code TLD. Absent when none does ("country not checked" in the review).
 */
export function deriveLeadCountry(input: LeadCountryInput): LeadCountry | undefined {
  const discovery = normalizeCountryCode(input.discoveryCountry);
  if (discovery) return { countryCode: discovery, source: 'discovery' };
  const address = countryFromAddress(input.address);
  if (address) return { countryCode: address, source: 'address' };
  const domain = countryFromDomain(input.domain);
  if (domain) return { countryCode: domain, source: 'domain' };
  return undefined;
}

/**
 * The country a lead's rule is chosen for: the one stored on it, else the one its domain's country-code TLD names (the
 * last step of the order above, deterministic). A lead nothing has reached yet, a backfill not run, is not read as
 * "country unknown" when its domain says Poland.
 */
export function leadCountryOf(lead: {
  countryCode?: string | null;
  domain?: string | null;
}): string | undefined {
  return (
    normalizeCountryCode(lead.countryCode) ??
    deriveLeadCountry({ domain: lead.domain })?.countryCode
  );
}
