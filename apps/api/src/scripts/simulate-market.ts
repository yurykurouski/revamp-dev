/**
 * REV-239: runs the synthetic market simulation and prints or writes the report. Pure: no database, no network, no
 * model, no clock. The same seed gives the same bytes.
 *
 *   npm run simulate:market --workspace=@revamp/api -- [--seed 42] [--lots 600] [--studios 20] [--releases 60] [--out report.md] [--json report.json]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { SimulationRequestSchema } from '@revamp/validation';
import { renderMarkdown, runSimulation, type SimulationParams } from '../simulation/index.js';

export interface SimulateArgs {
  params: SimulationParams;
  out?: string;
  json?: string;
}

const NUMERIC = ['seed', 'lots', 'studios', 'releases'] as const;

export function parseSimulateArgs(argv: readonly string[]): SimulateArgs {
  const raw: Record<string, number> = {};
  let out: string | undefined;
  let json: string | undefined;
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    if (!flag.startsWith('--')) throw new Error(`Unknown option ${flag}`);
    const name = flag.slice(2);
    const known =
      (NUMERIC as readonly string[]).includes(name) || name === 'out' || name === 'json';
    if (!known) throw new Error(`Unknown option ${flag}`);
    if (value === undefined) throw new Error(`Option ${flag} needs a value`);
    if (name === 'out') out = value;
    else if (name === 'json') json = value;
    else raw[name] = Number(value);
  }
  const parsed = SimulationRequestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(`Invalid ${issue.path.join('.') || 'options'}: ${issue.message}`);
  }
  const args: SimulateArgs = { params: parsed.data };
  if (out !== undefined) args.out = out;
  if (json !== undefined) args.json = json;
  return args;
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export function runSimulateCli(argv: readonly string[], print: (text: string) => void): void {
  const { params, out, json } = parseSimulateArgs(argv);
  const report = runSimulation(params);
  const markdown = renderMarkdown(report);
  if (json) writeFile(json, `${JSON.stringify(report, null, 2)}\n`);
  if (out) writeFile(out, markdown);
  else print(markdown);
}

// run only as a script (CommonJS build); importing it from a test runs nothing
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  try {
    runSimulateCli(process.argv.slice(2), (text) => process.stdout.write(text));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
