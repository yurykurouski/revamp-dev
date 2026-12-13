import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

// REV-275: the rules on main live in the repository as a ruleset body and a CODEOWNERS file.
const rootDir = path.resolve(__dirname, '../..');
const rulesetPath = path.join(rootDir, '.github/rulesets/main.json');
const codeownersPath = path.join(rootDir, '.github/CODEOWNERS');

interface Rule {
  type: string;
  parameters?: Record<string, unknown>;
}
interface Ruleset {
  name: string;
  target: string;
  enforcement: string;
  bypass_actors: unknown[];
  conditions: { ref_name: { include: string[]; exclude: string[] } };
  rules: Rule[];
}

const readRuleset = (): Ruleset => JSON.parse(fs.readFileSync(rulesetPath, 'utf-8')) as Ruleset;
const rule = (type: string): Rule => {
  const found = readRuleset().rules.find((r) => r.type === type);
  if (!found) throw new Error(`rule ${type} missing`);
  return found;
};

describe('ruleset of main (.github/rulesets/main.json, REV-275)', () => {
  it('is an active branch ruleset on the default branch with no bypass actors', () => {
    const rs = readRuleset();
    expect(rs.name).toBe('main');
    expect(rs.target).toBe('branch');
    expect(rs.enforcement).toBe('active');
    expect(rs.bypass_actors).toEqual([]);
    expect(rs.conditions.ref_name.include).toEqual(['~DEFAULT_BRANCH']);
  });

  it('has exactly the four expected rule types', () => {
    const types = new Set(readRuleset().rules.map((r) => r.type));
    expect(types).toEqual(
      new Set(['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks']),
    );
  });

  it('requires a pull request without a review and allows merge commits only', () => {
    const params = rule('pull_request').parameters!;
    expect(params.required_approving_review_count).toBe(0);
    expect(params.allowed_merge_methods).toEqual(['merge']);
  });

  it('requires an up-to-date branch and the names of the gates and stack-test jobs', () => {
    const params = rule('required_status_checks').parameters as {
      strict_required_status_checks_policy: boolean;
      required_status_checks: { context: string }[];
    };
    expect(params.strict_required_status_checks_policy).toBe(true);
    const wf = parse(fs.readFileSync(path.join(rootDir, '.github/workflows/ci.yml'), 'utf-8')) as {
      jobs: Record<string, { name?: string }>;
    };
    const expected = [wf.jobs['gates']?.name, wf.jobs['stack-test']?.name].sort();
    expect(params.required_status_checks.map((c) => c.context).sort()).toEqual(expected);
  });

  it('has a CODEOWNERS line naming the owner', () => {
    const lines = fs
      .readFileSync(codeownersPath, 'utf-8')
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('#'));
    expect(lines).toContain('* @yurykurouski');
  });
});
