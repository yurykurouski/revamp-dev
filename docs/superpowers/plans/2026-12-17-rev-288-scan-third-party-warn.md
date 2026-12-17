# REV-288: the image scan warns on third-party findings in PR and main runs, and fails in the weekly run

- **Ticket:** [REV-288](https://linear.app/revamp-proect/issue/REV-288/ci-image-scan-report-third-party-findings-on-prs-and-main-without) (Improvement)
- **Branch:** `ymorpheus/rev-288-scan-third-party-warn`
- **Worktree:** `../Revamp-dev-rev288`

## Problem

`npm run docker:scan` (REV-267) is the last step of the required `Stack test` job. It runs on every PR and every push to `main`, and fails on any fixable HIGH or CRITICAL finding in all 15 images. A new upstream CVE in a third-party image therefore blocks every PR and every deploy until someone adds ignore entries. In REV-286 that happened four times in two days, and only upstream could fix the cause.

## Decisions

1. **One option, `--third-party <fail|warn>`, in `scripts/docker-scan.mjs`.**
   - The default is `fail`. That keeps the local run strict, which is what checks an image bump.
   - Any other value exits with code 2 and a message, the same as a flag without a value.
2. **The policy lives in `runDockerScan`** (`scripts/lib/docker-scan.mjs`), as the option `thirdParty: 'fail' | 'warn'`.
   - The existing option named `thirdParty` holds the image list. Name the new one `thirdPartyMode`, to avoid the clash.
   - Every result gets `local: boolean`, taken from the target.
   - The exit code is decided like this:
     - an app image (`local`) with `error` or `failing.length > 0` always gives code 1;
     - a third-party image with `error` or failing findings gives code 1 only in `fail` mode;
     - in `warn` mode it adds nothing to the code.
   - Return `{ code, results, warnings }`. `warnings` lists the third-party results that would have failed in `fail` mode. It is empty in `fail` mode.
   - `evaluateReport` doesn't change: it still sorts the findings, and only the decision on the exit code moves.
3. **Annotations.**
   - In `warn` mode, the CLI prints one `::warning title=Image scan (third-party, not blocking)::<image> <id> <pkg> <installed> -> <fixed>` line per failing finding of a warning result.
   - It prints one `::warning ...::<image>: scan failed: <error>` line per third-party scan error.
   - An expired ignore entry of a warning result gets `::warning ...::<image>: ignore entry <id> expired <date>`.
   - The text goes through one small helper, `annotation(text)`, exported for the tests. It escapes `%` as `%25`, CR as `%0D` and LF as `%0A`, the GitHub escaping.
   - The lines print on every run. They are plain text in a local terminal, and the default is `fail` there anyway.
   - The per-image console lines read `WARN   ` (warning) instead of `FAIL   ` for a warning result.
   - The closing line reads `Image scan passed with N third-party warning(s) (… images, …s).` when there are warnings and the code is 0.
4. **Summary.**
   - `summaryMarkdown(results, { thirdPartyMode })`.
   - In `warn` mode, the failing findings and scan errors of third-party images move out of "Failing findings" and "Scan errors" into a new section, `### Third-party findings (not blocking on this run)`, placed first after the table.
   - That section opens with one sentence: "Third-party images can only be fixed by an upstream rebuild; these findings fail the weekly scheduled run. Bump the image or add a reviewed entry to `security/image-scan-ignore.yml`."
   - The table's Failing column shows the number with a `(warning)` suffix for those images.
   - In `fail` mode the output is the same as today. The existing summary tests must pass unchanged.
5. **CI** (`.github/workflows/ci.yml`, the `Scan images for known CVEs` step):
   - Run `npm run docker:scan -- --tag test --cache-dir ~/.cache/trivy-ci --third-party ${{ github.event_name == 'schedule' && 'fail' || 'warn' }}`.
   - Leave `if:` unset and add no `continue-on-error`: app images must still fail the required check.
   - Update the header comment block for REV-267 and the schedule line: a third-party finding is a warning on PR, push and manual runs, and fails the weekly run.
6. **Unchanged.**
   - The ignore file and its rules stay as they are; the 71 REV-286 entries stay, because the weekly run still uses them.
   - The DB cache, the image list and the retries stay as they are.

## Tests

### `scripts/__tests__/docker-scan.spec.ts`

Use the existing fake `scan` and `imageExists` dependencies of `runDockerScan`.

- **`runDockerScan`:**
  - in `fail` mode (the default), a failing third-party finding gives code 1, as today;
  - in `warn` mode, the same finding gives code 0, and the result is in `warnings`;
  - in `warn` mode, a third-party scan error gives code 0 and is in `warnings`;
  - in `warn` mode, a failing app image gives code 1, and so does an app scan error;
  - in `warn` mode with a clean run, `warnings` is empty;
  - an unknown mode throws.
- **`summaryMarkdown`:**
  - in `warn` mode, a third-party failing result appears under the new heading and not under "Failing findings", and its row says `(warning)`;
  - an app-image failure in the same run stays under "Failing findings";
  - in `fail` mode the existing expectations hold.
- **`annotation`:**
  - it escapes `%`, `\r` and `\n`;
  - it starts with `::warning title=`.

### `deploy/__tests__/ci-workflow.spec.ts`

In the REV-267 test, the scan step's `run` contains `--third-party ${{ github.event_name == 'schedule' && 'fail' || 'warn' }}`. The step still has no `if` and no `continue-on-error`.

### Optional CLI check

If the CLI has no test today, don't add a process-spawning test. Say so in the report.

## Docs (implementer, in the PR)

- **Root `AGENTS.md` §3.1.1**, the image-scan bullet. Keep "every image the repository runs must pass `npm run docker:scan`", and add:
  > in CI, a third-party image's finding is a warning on PRs, pushes and manual runs (`--third-party warn`, REV-288) and fails only the weekly scheduled run; our own images always fail.
- **`README.md`:**
  - the `docker:scan` command-table row: mention `--third-party warn`;
  - "Security: image scanning (REV-267)": a short paragraph on the two modes, and on what to do when the weekly run fails (bump, or add a reviewed ignore entry);
  - the CI section's Stack test paragraph (~line 844): one sentence;
  - the requirements row "No images with known CVEs" (~line 748): note that third-party findings only fail the weekly run.

## Docs (Opus, after the merge)

- `../Revamp-docs/containerization-expertise.md`, the "Образы без известных CVE" row: add REV-288, with the mode and the weekly run.
- Then run `docs:index` from Revamp-dev.

## Steps for the implementer (Sonnet)

1. **Read first:**
   - this plan;
   - `scripts/docker-scan.mjs` and `scripts/lib/docker-scan.mjs`;
   - `scripts/__tests__/docker-scan.spec.ts`;
   - `deploy/__tests__/ci-workflow.spec.ts` (the REV-267 test, near line 364);
   - `.github/workflows/ci.yml` (the header and the `stack-test` job);
   - the README sections named above.
2. **Install:** run `npm install` in the worktree.
3. **Commit:** one commit, `feat(REV-288): image scan warns on third-party findings outside the weekly run`, with the Sonnet co-author line. Don't push.
4. **Gates:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint` (0 errors, still 9 warnings);
   - `npm test`;
   - `npm run build`.
5. **Live check.** If Docker and the `revamp-trivy-cache` volume are available, run `npm run docker:scan -- --only redis --third-party warn` and `--third-party fail`, and report both exit codes and the output (the warning lines, if redis has any). Don't build app images for it. If it can't run, say why.
6. **Rules:**
   - Use foreground or background Bash only, never Monitor. Kill only your own PIDs.
   - No `git stash`. No `npm ci` in the main checkout.
   - Never touch `revamp-mongo`, `revamp-stack` or the dev data. Never read `.env`.
   - Don't use ports 4000, 5173, 4100 or 5174.
   - Don't change `security/image-scan-ignore.yml`.
   - Report every deviation.

**Report:**
- the commit;
- the gate numbers;
- each file changed;
- the new tests;
- the live check output;
- any deviation.
