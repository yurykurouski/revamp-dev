import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { describe, it, expect } from 'vitest';
import { EnvSchema } from '../env.js';

describe('worker env schema: MVP LLM provider (REV-30)', () => {
  it('defaults the Claude CLI settings and leaves the provider unset', () => {
    const env = EnvSchema.parse({});
    expect(env.MVP_LLM_PROVIDER).toBeUndefined();
    expect(env.CLAUDE_CLI_PATH).toBe('claude');
    expect(env.CLAUDE_CLI_MODEL).toBe('sonnet');
    expect(env.CLAUDE_CLI_TIMEOUT_MS).toBe(120000);
  });

  it('accepts claude-cli as the provider and coerces the timeout', () => {
    const env = EnvSchema.parse({
      MVP_LLM_PROVIDER: 'claude-cli',
      CLAUDE_CLI_PATH: '/opt/bin/claude',
      CLAUDE_CLI_MODEL: 'opus',
      CLAUDE_CLI_TIMEOUT_MS: '90000',
    });
    expect(env.MVP_LLM_PROVIDER).toBe('claude-cli');
    expect(env.CLAUDE_CLI_PATH).toBe('/opt/bin/claude');
    expect(env.CLAUDE_CLI_MODEL).toBe('opus');
    expect(env.CLAUDE_CLI_TIMEOUT_MS).toBe(90000);
  });

  it('treats an empty provider (as in .env.example) as unset', () => {
    expect(EnvSchema.parse({ MVP_LLM_PROVIDER: '' }).MVP_LLM_PROVIDER).toBeUndefined();
  });

  it('rejects an unknown provider', () => {
    expect(() => EnvSchema.parse({ MVP_LLM_PROVIDER: 'llama' })).toThrow();
  });

  it('rejects a non-positive or non-numeric timeout', () => {
    expect(() => EnvSchema.parse({ CLAUDE_CLI_TIMEOUT_MS: '0' })).toThrow();
    expect(() => EnvSchema.parse({ CLAUDE_CLI_TIMEOUT_MS: 'soon' })).toThrow();
  });

  it('accepts a Vision provider and treats an empty one as unset (REV-51)', () => {
    expect(EnvSchema.parse({}).VISION_LLM_PROVIDER).toBeUndefined();
    expect(EnvSchema.parse({ VISION_LLM_PROVIDER: '' }).VISION_LLM_PROVIDER).toBeUndefined();
    expect(EnvSchema.parse({ VISION_LLM_PROVIDER: 'claude-cli' }).VISION_LLM_PROVIDER).toBe(
      'claude-cli',
    );
    expect(() => EnvSchema.parse({ VISION_LLM_PROVIDER: 'gemini' })).toThrow();
  });
});

describe('worker env schema: MVP page self-review (REV-143)', () => {
  it('MVP_PAGE_SELF_REVIEW is off by default and reads "false" as off (REV-143)', () => {
    expect(EnvSchema.parse({}).MVP_PAGE_SELF_REVIEW).toBe(false);
    expect(EnvSchema.parse({ MVP_PAGE_SELF_REVIEW: 'true' }).MVP_PAGE_SELF_REVIEW).toBe(true);
    for (const off of ['false', '0', 'off', ''])
      expect(EnvSchema.parse({ MVP_PAGE_SELF_REVIEW: off }).MVP_PAGE_SELF_REVIEW).toBe(false);
  });

  it('keeps reading MVP_COMPLETENESS_LLM as on by default', () => {
    expect(EnvSchema.parse({}).MVP_COMPLETENESS_LLM).toBe(true);
    expect(EnvSchema.parse({ MVP_COMPLETENESS_LLM: 'false' }).MVP_COMPLETENESS_LLM).toBe(false);
  });
});

describe('worker env schema: production settings (REV-211)', () => {
  it('keeps the long-standing concurrency by default and takes it from the environment', () => {
    const defaults = EnvSchema.parse({});
    expect([
      defaults.AUDIT_CONCURRENCY,
      defaults.AI_CONCURRENCY,
      defaults.DEPLOY_CONCURRENCY,
    ]).toEqual([2, 5, 5]);
    const small = EnvSchema.parse({
      AUDIT_CONCURRENCY: '1',
      AI_CONCURRENCY: '1',
      DEPLOY_CONCURRENCY: '1',
    });
    expect([small.AUDIT_CONCURRENCY, small.AI_CONCURRENCY, small.DEPLOY_CONCURRENCY]).toEqual([
      1, 1, 1,
    ]);
  });

  it.each(['0', '21', 'many', '1.5'])('rejects the concurrency %s', (value) => {
    expect(() => EnvSchema.parse({ AUDIT_CONCURRENCY: value })).toThrow();
  });

  it('S3_PUBLIC_URL is optional, blank counts as unset, and must be a URL', () => {
    expect(EnvSchema.parse({}).S3_PUBLIC_URL).toBeUndefined();
    expect(EnvSchema.parse({ S3_PUBLIC_URL: '  ' }).S3_PUBLIC_URL).toBeUndefined();
    expect(
      EnvSchema.parse({ S3_PUBLIC_URL: 'https://files.example.test/storage' }).S3_PUBLIC_URL,
    ).toBe('https://files.example.test/storage');
    expect(() => EnvSchema.parse({ S3_PUBLIC_URL: 'files.example.test' })).toThrow();
  });
});

describe('worker env schema: shutdown deadline (REV-270)', () => {
  it('defaults the drain deadline to 50 000 ms and accepts the range', () => {
    expect(EnvSchema.parse({}).WORKERS_SHUTDOWN_TIMEOUT_MS).toBe(50_000);
    expect(
      EnvSchema.parse({ WORKERS_SHUTDOWN_TIMEOUT_MS: '5000' }).WORKERS_SHUTDOWN_TIMEOUT_MS,
    ).toBe(5_000);
    expect(
      EnvSchema.parse({ WORKERS_SHUTDOWN_TIMEOUT_MS: '600000' }).WORKERS_SHUTDOWN_TIMEOUT_MS,
    ).toBe(600_000);
  });

  it('rejects a deadline below 5 000 or above 600 000', () => {
    expect(() => EnvSchema.parse({ WORKERS_SHUTDOWN_TIMEOUT_MS: '1000' })).toThrow();
    expect(() => EnvSchema.parse({ WORKERS_SHUTDOWN_TIMEOUT_MS: '700000' })).toThrow();
  });
});

describe('.env.example (REV-293)', () => {
  it('is accepted by the workers environment schema', () => {
    const file = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../../../.env.example',
    );
    const example = dotenv.parse(readFileSync(file));
    const result = EnvSchema.safeParse(example);
    const issues = result.success
      ? ''
      : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    expect(issues).toBe('');
  });
});

describe('worker env schema: retention periods (REV-294)', () => {
  it('defaults to the periods of the Privacy Notice', () => {
    const env = EnvSchema.parse({});
    expect(env.RETENTION_UNCONFIRMED_REQUEST_DAYS).toBe(30);
    expect(env.RETENTION_CONSENT_YEARS).toBe(3);
    expect(env.RETENTION_LEAD_INACTIVE_MONTHS).toBe(24);
  });

  it('coerces a value and accepts the minimum', () => {
    const env = EnvSchema.parse({
      RETENTION_UNCONFIRMED_REQUEST_DAYS: '7',
      RETENTION_CONSENT_YEARS: '1',
      RETENTION_LEAD_INACTIVE_MONTHS: '6',
    });
    expect([
      env.RETENTION_UNCONFIRMED_REQUEST_DAYS,
      env.RETENTION_CONSENT_YEARS,
      env.RETENTION_LEAD_INACTIVE_MONTHS,
    ]).toEqual([7, 1, 6]);
  });

  it('rejects a value under the minimum, over the maximum or not a whole number, so a typo cannot erase live data', () => {
    for (const bad of [
      { RETENTION_UNCONFIRMED_REQUEST_DAYS: '6' },
      { RETENTION_UNCONFIRMED_REQUEST_DAYS: '0' },
      { RETENTION_UNCONFIRMED_REQUEST_DAYS: '366' },
      { RETENTION_CONSENT_YEARS: '0' },
      { RETENTION_CONSENT_YEARS: '11' },
      { RETENTION_LEAD_INACTIVE_MONTHS: '5' },
      { RETENTION_LEAD_INACTIVE_MONTHS: '121' },
      { RETENTION_LEAD_INACTIVE_MONTHS: '2.5' },
      { RETENTION_LEAD_INACTIVE_MONTHS: 'soon' },
    ])
      expect(() => EnvSchema.parse(bad)).toThrow();
  });
});
