import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderMarkdown, runSimulation } from '../report.js';

// REV-239: the committed seed-42 report is the thesis evidence; a change to the model or the pricing must regenerate it
// (`npm run simulate:market --workspace=@revamp/api -- --out ../../docs/simulation/2026-11-29-market-simulation-seed42.md`)
describe('the committed seed-42 report', () => {
  it('is what the default run renders today, byte for byte', () => {
    const committed = readFileSync(
      resolve(process.cwd(), 'docs/simulation/2026-11-29-market-simulation-seed42.md'),
      'utf8',
    );
    expect(renderMarkdown(runSimulation())).toBe(committed);
  });
});
