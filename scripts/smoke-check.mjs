#!/usr/bin/env node
// REV-276: node scripts/smoke-check.mjs <url> <expected-release>   (SMOKE_RETRIES, SMOKE_DELAY_MS)
import { smokeCheck } from './lib/smoke-check.mjs';

const [url, release] = process.argv.slice(2);
if (!url || !release) {
  console.error('Usage: node scripts/smoke-check.mjs <url> <expected-release>');
  process.exit(2);
}
const number = (name, fallback) => {
  const n = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(n) && n >= 0 ? n : fallback;
};
const ok = await smokeCheck({
  url,
  release,
  retries: number('SMOKE_RETRIES', 12),
  delayMs: number('SMOKE_DELAY_MS', 5000),
});
process.exit(ok ? 0 : 1);
