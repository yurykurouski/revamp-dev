# REV-275: enforce the gates on `main` with a versioned ruleset — implementation plan

> **For agentic workers:** TDD strictly (run each new test red first and show it). Work only in `/Users/yurykurouski/code/ehu/Revamp-dev-rev275`. Run `npm install --no-audit --no-fund --ignore-scripts` once (never `npm ci`). Foreground/background Bash, never Monitor; kill only your own processes; never `git stash`. `npm run format` before each commit. Do not push, open PRs, call `gh api` with a write method, or touch Linear.

**Ticket:** [REV-275](https://linear.app/revamp-proect/issue/REV-275), "make quality gates enforceable on main".
**Branch:** `ymorpheus/rev-275-main-ruleset`

## User decisions (2026-12-13)

- **No required review.** A pull request plus the passing checks are required, with no approving review. There is one maintainer, and the agents merge as that user. The criterion row "Code review required" stays *Not done* and gives this reason.
- **Notifications are GitHub's own.** That means the check status on PRs and commits, and GitHub's e-mail for a failed workflow run, which names the failed jobs. There is no chat webhook job and no secret. The "Pipeline notifications" row says so.
- **The MinIO password flake is fixed in this ticket**, as one extra commit (Task 3). On 2026-12-12 main run 49039046238 failed in `Stack test`: the generated MinIO secret began with `-`, and `mc alias set` read it as a flag (`flag provided but not defined: -Ovf0…`).

## Facts

- `main` has **classic branch protection**: required checks `Gates` and `Stack test` (app id 15368), `strict: false`, `enforce_admins: false`, no PR requirement, force pushes and deletion blocked. There are no rulesets. The README (around line 815) and the criterion rows `Successful pipeline required` and `Code review required` (around lines 863–864) describe this.
- No workflow pushes to `main`. `Images` pushes to GHCR, and `Deploy` uses SSH.
- The pipeline merges with `gh pr merge --merge`. `.git-blame-ignore-revs` (REV-272) depends on merge commits keeping the hashes of the branch commits; a squash or rebase merge would rewrite them.
- Random secrets come from `crypto.randomBytes(n).toString('base64url')`, whose alphabet includes `-` and `_`. The sites that can reach a command line:
  - `scripts/lib/stack-test.mjs:39` `randomValue`, used for every test-stack credential including `STACK_S3_*`;
  - `scripts/lib/dev-stack.mjs:124` `randomMongoPassword`, `:190` the `ensureJwtSecret` default and `:227` the `ensureStackSecrets` default (MinIO credentials and the Grafana password for `stack:up`).

  `stack-smoke.mjs:212` and `stack-metrics.mjs:269` are API sign-up passwords sent as JSON, so they are safe. Leave them alone.
- `mc alias set` gets the credentials as positional arguments in `docker-compose.yml:79` and `docker-compose.full.yml:153`, without quotes, and in `docker-compose.prod.yml:173`, with quotes. Quoting does not stop a leading `-` from being read as a flag.

## Rulings (final)

1. **A repository ruleset replaces the classic protection**, so there is one source of truth and it lives in the repository. The file is `.github/rulesets/main.json`, in the body format of `POST /repos/{owner}/{repo}/rulesets`:
   ```json
   {
     "name": "main",
     "target": "branch",
     "enforcement": "active",
     "bypass_actors": [],
     "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
     "rules": [
       { "type": "deletion" },
       { "type": "non_fast_forward" },
       {
         "type": "pull_request",
         "parameters": {
           "required_approving_review_count": 0,
           "dismiss_stale_reviews_on_push": false,
           "require_code_owner_review": false,
           "require_last_push_approval": false,
           "required_review_thread_resolution": false,
           "allowed_merge_methods": ["merge"]
         }
       },
       {
         "type": "required_status_checks",
         "parameters": {
           "strict_required_status_checks_policy": true,
           "do_not_enforce_on_create": false,
           "required_status_checks": [
             { "context": "Gates", "integration_id": 15368 },
             { "context": "Stack test", "integration_id": 15368 }
           ]
         }
       }
     ]
   }
   ```
   - **No bypass actors.** The rules bind the owner as well, so a red PR cannot be merged even with `--admin`. In an emergency the owner edits the ruleset in Settings.
   - **Merge commits only**, because of `.git-blame-ignore-revs`.
   - **Strict:** a branch must be up to date with `main`. The pipeline already merges `origin/main` into the branch before merging.
2. **`.github/CODEOWNERS`** contains `* @yurykurouski`, with a comment that it names the owner and that no review is required (decision 2026-12-13). The ticket asks for it, and it documents ownership.
3. **The Opus session applies the ruleset after the PR merges**, not the implementer, and the README tells the owner how to do it again:
   - create: `gh api -X POST repos/yurykurouski/revamp-dev/rulesets --input .github/rulesets/main.json`
   - update: `gh api -X PUT repos/yurykurouski/revamp-dev/rulesets/<id> --input .github/rulesets/main.json`
   - check the live state: `gh api repos/yurykurouski/revamp-dev/rules/branches/main`

   After the ruleset is active, the classic protection is removed (`gh api -X DELETE repos/yurykurouski/revamp-dev/branches/main/protection`). **Approving this plan approves these repository-settings changes.**
4. **Secrets never start with `-`.** A new helper `randomToken(bytes)` in a new file `scripts/lib/random-token.mjs` (plain Node) returns `crypto.randomBytes(bytes).toString('base64url')` and draws again while the result starts with `-`. An optional second argument, `draw = crypto.randomBytes`, keeps it testable. The four generator sites above use it. The defaults of injected parameters stay injectable, so the existing tests keep passing. The compose files are not changed: a safe value needs no `--`, and BusyBox and mc handling of `--` were not verified.

## Task 1: ruleset file and its test (TDD)

New `deploy/__tests__/repo-rules.spec.ts`:
1. `.github/rulesets/main.json` parses. Its name is `main`, target `branch`, enforcement `active`, `bypass_actors` is `[]`, and `ref_name.include` is `["~DEFAULT_BRANCH"]`.
2. Its rule types are exactly `deletion`, `non_fast_forward`, `pull_request` and `required_status_checks` (as a set).
3. In `pull_request`: `required_approving_review_count` is `0` and `allowed_merge_methods` is `["merge"]`.
4. In `required_status_checks`: `strict_required_status_checks_policy` is `true`, and the check contexts are exactly the `name`s of the `gates` and `stack-test` jobs in `.github/workflows/ci.yml`, read with the same YAML parsing as `ci-workflow.spec.ts`. Renaming a job then fails this test.
5. `.github/CODEOWNERS` has a non-comment line `* @yurykurouski`.

Run red, add the two files, run green. Commit `ci(REV-275): versioned ruleset for main and CODEOWNERS`.

## Task 2: README and docs (no behavior)

1. README CI/CD section: replace the **Branch protection on `main`** paragraph (around line 815) with a **Rules on `main` (REV-275)** paragraph that says:
   - the ruleset in `.github/rulesets/main.json` is the source of truth, replacing the classic branch protection;
   - what it enforces: a pull request, the required checks `Gates` and `Stack test` passing on an up-to-date branch, merge commits only (why: `.git-blame-ignore-revs`), no force pushes, no deletion, no bypass, the owner included;
   - no review is required, because there is one maintainer (decision 2026-12-13), and `CODEOWNERS` names the owner;
   - the three `gh api` commands from ruling 3;
   - notifications are GitHub's own: the check status on PRs and commits, and GitHub's e-mail for a failed run, which lists the failed jobs (Settings → Notifications → Actions). There is no chat channel (decision 2026-12-13).
2. Criterion rows (keep the names exactly):
   - `Successful pipeline required`: Done | `.github/rulesets/main.json` | `gh api repos/yurykurouski/revamp-dev/rules/branches/main`: `pull_request` and `required_status_checks` (`Gates`, `Stack test`, strict).
   - `Code review required`: `Not done: decision, one maintainer (REV-275)` | `.github/rulesets/main.json`, `.github/CODEOWNERS` | `required_approving_review_count` is `0`.
   - `Pipeline notifications`: `Partly: GitHub's own (REV-275)` | `.github/workflows/ci.yml` | Check status on PRs and commits and GitHub's failed-run e-mail naming the failed jobs; no Slack, Teams or Discord (decision 2026-12-13).
3. `docs/agents/ticket-pipeline.md` §4.3 step 5: add one sentence. `main` accepts only a PR merged with a merge commit, after `Gates` and `Stack test` pass on a branch that is up to date with `main` (ruleset, REV-275); `gh pr merge --merge` is the only merge method.
4. Run `npx vitest run deploy/__tests__` and get green. Commit `docs(REV-275): document the main ruleset and GitHub notifications`.

## Task 3: secrets never start with `-` (TDD)

1. New `scripts/__tests__/random-token.spec.ts`:
   - with an injected `draw` that returns a buffer whose base64url starts with `-` the first time (`Buffer.from([0xf8, …])` encodes to `-…`; check the bytes in the test with `toString('base64url')`) and a normal buffer the second time, `randomToken(18, draw)` returns the second value and `draw` is called twice;
   - 5,000 real calls never start with `-`, and every result matches `/^[A-Za-z0-9_][A-Za-z0-9_-]*$/`;
   - `randomToken(18)` has length 24.
2. Red, then implement `scripts/lib/random-token.mjs`. Green.
3. Replace the four sites: `stack-test.mjs` `randomValue = (bytes = 18) => randomToken(bytes)`, `dev-stack.mjs` `randomMongoPassword`, the `ensureJwtSecret` default (48) and the `ensureStackSecrets` default (24/18). Keep the function signatures.
4. Add one test in `scripts/__tests__/stack-test.spec.ts`, or wherever `buildTestEnv` is tested: `buildTestEnv` with its default random function gives no value that starts with `-`, over 200 builds. Red first, by temporarily reverting the stack-test site and showing it can fail. If that check is not reliably red with 200 tries, instead assert that `stack-test.mjs` imports `randomToken`, and say so.
5. Run `npx vitest run scripts/__tests__` and get green. Commit `fix(REV-275): generated secrets never start with "-" (mc read one as a flag)`.

## Task 4: gates

In order, reporting each result: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, 9 warnings), `npm test`, `npm run build`. Do not run `npm run stack:test` locally, because it would collide with the shared Docker. CI runs it.

## Report

Commits, gate results, Plan deviations, Docs to update in `../Revamp-docs`.

## Opus steps after the implementer

1. Review, re-run gates, push, open the PR, and merge it with green checks under the **current** classic protection.
2. Apply the ruleset (`POST`), check `rules/branches/main`, then delete the classic protection.
3. **Proof of "a PR with a red Gates check cannot be merged":**
   - open a throwaway PR with a misformatted file and wait for `Gates` to fail at `Format check`;
   - `gh pr merge --merge` must be refused, and so must `gh pr merge --merge --admin`;
   - close the PR and delete the branch.
4. **Proof of "a failed deploy sends a message with the failed job name":** GitHub's failed-run e-mail. With the user's permission, find it for run 49039046238 (2026-12-12, `Stack test` failed) in the user's mailbox. Otherwise the user confirms it.
5. **"No webhook URL in the repository or the logs":** there is no webhook; `git grep -i webhook` shows nothing new.
6. Main CI, deploy and health; docs in `../Revamp-docs` (the quality-gates and notifications rows, if any); close the ticket with the decisions written in the closing comment.
