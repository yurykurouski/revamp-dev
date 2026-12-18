# REV-182: investigation of a fast ("System 1") model for simple pipeline steps

Ticket: [REV-182](https://linear.app/revamp-proect/issue/REV-182/investigate-system-1-fastcheap-llm-for-simple-pipeline-steps)
Branch: `ymorpheus/rev-182-system1-llm-investigation`

**Investigation only: no runtime code change.** The deliverable is an ADR-style section in `../Revamp-docs/research.md` (ADR 29, after ADR 28, in Russian like the rest of the file). This branch carries only this plan; measurement scripts live in the scratchpad and are described (not committed) in the ADR.

## What is known (Opus survey, 2026-12-18)

* All model calls go through `apps/workers/src/services/llm-client.ts` (`LlmClient`: providers `anthropic`, `openai`, `gemini`, `claude-cli`; catalog `LLM_PROVIDERS` in `@revamp/shared-types`: Opus 5 / Sonnet 5 / Haiku 4.5, GPT-4o / 4o-mini, Gemini 1.5 Pro / Flash, CLI `sonnet` / `opus` / `haiku`; CLI default `CLAUDE_CLI_MODEL=sonnet`). The Vision critique has its own clients in `design-critique.service.ts` (hard-coded `claude-3-5-sonnet-20241022`, `gpt-4o`, CLI).
* Call sites found: `DesignCritiqueService` (vision, `DesignCritiqueOutputSchema`, templated fallback REV-101), `MvpPageGenerator.generate` / `.change` (page HTML+CSS with screenshots, `checkMvpPage`), the self-review pass (`MVP_PAGE_REVIEW_PROMPT`, REV-143, behind `MVP_PAGE_SELF_REVIEW`), `MvpCompletenessJudge` (`CompletenessJudgeOutputSchema`, maxTokens 3000; used by `mvp-completeness.service.ts`, `purchase-verification.ts`, `owner-preview.worker.ts`). There is **no** outreach personalizer model call today (the draft is a template); say so. The ticket's "grouping/classification by id" call was removed with the old pipeline (REV-141); say so.
* This machine has **no API keys** set (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` unset); `MVP_LLM_PROVIDER=claude-cli`. Production has no model key at all (REV-211). So measurements run through the local Claude Code CLI only, `sonnet` (current default) vs `haiku` (the fast candidate).

## Steps

1. **Inventory** (criterion 1): for every call site above, confirm by reading the code: task type, inputs (text size in characters and approximate tokens, images and their count/size), output size (`maxTokens`), provider/model selection (env var, operator pick, catalog default), the Zod schema or check that validates the answer, retries and the fallback on failure. Grep the whole `apps/workers/src` and `apps/api/src` for any other model call (`LlmClient`, `fetch(` to a model host, `claude-cli`) so none is missed.
2. **Classify** (criterion 2): System 1 candidate (short structured output, classification, checklist judging) vs System 2 (page design, vision critique, free text), with the reason per call.
3. **Compare candidates** (criterion 3): Claude Haiku 4.5 vs Sonnet 5 / Opus 5; GPT-4o-mini vs GPT-4o; a current Gemini Flash vs Pro. For each: price per 1M input/output tokens, vision support, structured-output support, typical latency. **Take prices and model facts from the providers' official pricing/model pages (fetch them), cite each URL with the date read**; never from memory. Note the catalog's out-of-date entries (Gemini 1.5, the Vision service's 2024 Sonnet id) as a finding.
4. **Measure** (criterion 4), through the CLI only, **at most 24 model calls in total** (they use the user's Claude subscription; stop and report if a call fails for quota):
   * Completeness judge (the main System 1 candidate): build its input from the two recorded generations (`apps/workers/src/services/__tests__/fixtures/page-gen/answers/falcodent.recorded.json`, `adwokatpiatkowska.changes.recorded.json`: brief + page) the way `mvp-completeness.service.ts` does; run `sonnet` and `haiku` 3 times each per site (12 calls). Record per call: wall time, schema valid or not, the verdict per item; compare agreement between models and run-to-run stability.
   * Vision critique (expected System 2): if a stored screenshot pair is available in the repo's fixtures, run `sonnet` and `haiku` twice each on one site (4 calls) and compare schema validity, the scores and whether the text invents numbers. If no screenshot fixture exists, skip and say so.
   * Page generation is System 2 by design (REV-135); do **not** measure it with Haiku beyond, optionally, one `generate_mvp_page.ts --provider claude-cli --model haiku` run on one recorded site (≤ 4 calls with retries) to show whether `checkMvpPage` accepts it.
   * Call the services through a scratchpad script (`/private/tmp/claude-501/s/294128955918/scratchpad/rev182/`) importing the workers' classes with `tsx`, run from the repo root; never through the queues, never against a database, never in a worker process.
5. **Grounding** (criterion 5): from the code and the measured answers, state whether a fast model adds risk of invented numbers or contacts: which outputs are validated by Zod, which by deterministic checks (`checkMvpPage`, grounding flags), and where a weaker model could only make the answer fail validation (safe) versus pass it wrongly (risk).
6. **Routing** (criterion 6): how a per-step model would fit `MVP_LLM_PROVIDER`, `VISION_LLM_PROVIDER`, the operator's pick in the dashboard (`/mvp/providers`), and `LlmClient` options; the fallback when the fast model fails (escalate to the strong model once, or fail as today; never a stand-in value, REV-45/100).
7. **Recommendation** (criterion 7): adopt / adopt for named steps / reject, with a cost and latency estimate per audit and per MVP using the measured tokens and the cited prices; list follow-up tickets (titles and one-line scope) if adopting; do not create them.
8. **Write ADR 29** in `../Revamp-docs/research.md`: context, options, the inventory table, measurements table (calls, model, time, valid %, agreement), decision, consequences, follow-ups, sources. Run `npm run docs:index` from Revamp-dev. **Do not commit or push Revamp-docs**; leave it staged-ready and report the diff summary (Opus reviews and commits after the merge).

## Gates (this branch has only the plan)

`npm run format:check` and `npm test` once at the end to show nothing changed; no other gate needed. Report them.

## Report

The inventory, classification, the prices with sources, every measured call (model, site, time, valid, verdicts), the recommendation, the follow-up list, the ADR text location and line range, and every deviation.
