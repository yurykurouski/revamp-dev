# REV-311: Vision critique on the catalog models — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With an `ANTHROPIC_API_KEY`, an audit gets a real design rating again, and the critique can no longer keep a model or request rule of its own.

**Architecture:** `DesignCritiqueService` stops making its own Anthropic and OpenAI HTTP calls and delegates both to `LlmClient` (the page generator's client), without passing a model, so the model is `LLM_PROVIDER_CATALOG`'s default. Provider choice, retries, Zod validation, the template fallback and the `claude-cli` path stay in the service.

**Tech Stack:** TypeScript, Vitest.

**Spec:** Linear REV-311; `../Revamp-docs/research.md`, REV-182 ADR, recommendation 5.

## Facts checked during planning (28 Dec 2026)

- `claude-3-5-sonnet-20241022`: retired 2025-10-28, the Messages API answers 404 (platform.claude.com, Model deprecations).
- The catalog default `claude-opus-5`: active, retirement not sooner than 2027-07-24, accepts images.
- On `anthropic-version: 2023-06-01`, Claude 4.7 and later accept only `temperature` 1; 0.2 and 0.0 are a 400 (Thinking configuration, Sampling parameters). So a new name alone would still fail every call. `LlmClient` already omits it (`ANTHROPIC_NO_SAMPLING`).
- `claude-opus-5` thinks adaptively when `thinking` is omitted, and `max_tokens` covers thinking and text together. The critique's 1500 could cut the JSON off; `LlmClient`'s Anthropic default is 16 000.
- `gpt-4o`: works until 2027-01-14, then shut down (developers.openai.com, Deprecations). Its successor belongs in the catalog and also affects the page generator and the dashboard: separate ticket. After this change the critique follows the catalog.
- `LlmClient` already sends images to both providers as text first, then images, as the critique does. Differences on OpenAI: no `detail: 'high'` (Task 1 adds it), `response_format: json_object` (wanted: the prompt asks for a raw JSON object), and 2000 instead of 1500 output tokens (harmless).

## Global Constraints

- No paid model call: every test uses a fake fetcher.
- Do not change `LLM_PROVIDER_CATALOG`, the prompt, the `claude-cli` path, or the messages of `unavailableReason()`.
- Do not touch the main checkout, `note/`, `scripts/k2_repeatability.ts` or `scripts/k3_first_attempt.ts`.
- Run vitest from the worktree root, never inside `apps/workers`.

---

### Task 1: `LlmClient` can ask OpenAI for high image detail

**Files:** Modify `apps/workers/src/services/llm-client.ts`; test `apps/workers/src/services/__tests__/llm-client.spec.ts`.

**Produces:** `LlmImage.detail?: 'high'`, sent only to OpenAI.

- [ ] **Step 1: failing test**, in `describe('images and usage (REV-113)')`:

```ts
it('asks OpenAI for high detail only when an image wants it, and never tells Anthropic (REV-311)', async () => {
  const detailed = { ...img, detail: 'high' as const };
  const openai = okJson({ choices: [{ message: { content: '{}' } }] });
  await new LlmClient({
    provider: 'openai',
    openaiApiKey: 'k',
    customFetcher: openai as unknown as typeof fetch,
  }).complete({ systemPrompt: 'S', userPrompt: 'U', temperature: 0, images: [detailed] });
  expect(JSON.parse(openai.mock.calls[0]![1].body).messages[1].content[1].image_url).toEqual({
    url: 'data:image/webp;base64,YWJj',
    detail: 'high',
  });

  const anthropic = okJson({ content: [{ type: 'text', text: '{}' }] });
  await new LlmClient({
    provider: 'anthropic',
    anthropicApiKey: 'k',
    customFetcher: anthropic as unknown as typeof fetch,
  }).complete({ systemPrompt: 'S', userPrompt: 'U', temperature: 0, images: [detailed] });
  expect(anthropic.mock.calls[0]![1].body).not.toContain('detail');
});
```

- [ ] **Step 2:** `npx vitest run apps/workers/src/services/__tests__/llm-client.spec.ts` fails on the missing `detail`.
- [ ] **Step 3: implement.** In `LlmImage` add:

```ts
  /** OpenAI's image detail; its own default otherwise. The other providers have no such setting (REV-311) */
  detail?: 'high';
```

and in `callOpenAi`:

```ts
image_url: {
  url: `data:${image.mediaType};base64,${base64(image)}`,
  ...(image.detail ? { detail: image.detail } : {}),
},
```

- [ ] **Step 4:** the spec passes, the existing OpenAI image test (no `detail`) included.

### Task 2: the critique calls `LlmClient`

**Files:** Modify `apps/workers/src/services/design-critique.service.ts`; tests `apps/workers/src/services/__tests__/design-critique.service.spec.ts`, `apps/workers/src/workers/__tests__/audit.worker.spec.ts`.

- [ ] **Step 1: tests first** in `design-critique.service.spec.ts`:
  - Import `LLM_PROVIDER_CATALOG` from `@revamp/shared-types`, with `const catalogDefault = (id: string) => LLM_PROVIDER_CATALOG.find((p) => p.id === id)!.defaultModel;`.
  - Anthropic success test: the response starts with `{ type: 'thinking', thinking: '' }`; expect `modelUsed` and `body.model` to be `catalogDefault('anthropic')`, `body` not to have `temperature`, `body.max_tokens` to be 16000, and the content to be text, mobile image, desktop image.
  - OpenAI success test: `modelUsed` and `body.model` are `catalogDefault('openai')`, `temperature` 0.2, both images carry `detail: 'high'`.
  - Move the "retry with temperature 0.0" test to the OpenAI provider and response shape (Anthropic no longer gets a temperature); keep both assertions.
  - New: an Anthropic answer with only a thinking block, three times, gives the fallback with `fallbackReason` containing `anthropic response has no text`.
  - New: `it.each(['anthropic', 'openai'] as const)`: `new DesignCritiqueService({ provider, anthropicApiKey: 'k', openaiApiKey: 'k' }).modelName` equals both `catalogDefault(provider)` and `new LlmClient({ provider }).modelName`.
  - Every other test stays as it is, the error text `Anthropic API error (529): overloaded` included.
  - `audit.worker.spec.ts` lines 254 and 447: `claude-opus-5` (mock data that is passed through).
- [ ] **Step 2:** run both specs; the new assertions fail on the old model name and temperature.
- [ ] **Step 3: implement.**
  - Constructor: replace the `fetcher` field with

```ts
    // The page generator's client, so the model and the request rules come from one place (REV-311)
    if (this.provider === 'anthropic' || this.provider === 'openai') {
      this.llm = new LlmClient({
        provider: this.provider,
        anthropicApiKey: this.anthropicApiKey,
        openaiApiKey: this.openaiApiKey,
        customFetcher: options.customFetcher,
      });
    }
```

    after the provider is chosen, with the field `private llm?: LlmClient;`.
  - `modelName`: `claude-cli` as today; otherwise `this.llm?.modelName ?? 'none'`.
  - `analyzeDesign`: `const res = this.provider === 'claude-cli' ? await this.callClaudeCliVision(input) : await this.callApiVision(input, currentTemperature);`, with the comment that the CLI and current Anthropic models take no temperature, so their retries rerun the same prompt.
  - Replace `callAnthropicVision` and `callOpenAiVision` with

```ts
  /** Calls the provider's catalog model over HTTP with the screenshots after the text (REV-311) */
  private async callApiVision(
    input: AnalyzeDesignInput,
    temperature: number,
  ): Promise<{ rawResponse: string; tokenUsage?: TokenUsage }> {
    const res = await this.llm!.completeWithUsage({
      systemPrompt: DESIGN_CRITIQUE_SYSTEM_PROMPT,
      userPrompt: this.buildUserPrompt(input),
      temperature,
      images: this.screenshots(input).map((image) => ({ ...image, detail: 'high' as const })),
    });
    if (!res.text) throw new Error(`${this.provider} response has no text`);
    return { rawResponse: res.text, tokenUsage: res.usage };
  }
```

  - Extract `screenshots(input)` (mobile, then desktop when present) and use it in `callClaudeCliVision` too. The CLI's images must not get `detail`: its test compares them exactly.
  - The class comment "2 retries on parsing error with temperature dropped to 0.0" gains "where the model takes one".
- [ ] **Step 4:** both specs and `llm-client.spec.ts` pass; `git grep -nE "claude-3" -- 'apps/*/src' 'packages/*/src' scripts` finds only test files.
- [ ] **Step 5:** commit `fix(REV-311): vision critique uses the catalog model through LlmClient`.

### Task 3: docs in this repository

- [ ] `README.md`, `VISION_LLM_PROVIDER` row: add "With an API key, the critique uses the provider's default model from `LLM_PROVIDER_CATALOG`, like the page (REV-311)." `.env.example` names no critique model: no change.
- [ ] `apps/workers/AGENTS.md`, at the measurement rule (line 26): add "The critique calls the vision model through `LlmClient` with the catalog's default model (REV-311): never a model name or an HTTP call of its own."
- [ ] Commit `docs(REV-311): the critique's model comes from the catalog`.

### Task 4: gates

- [ ] `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
- The dashboard, sign-in and review flow are untouched, so `test:e2e` is not needed. A live check needs a paid call and is done only with the user's yes.

### After the merge: `../Revamp-docs`

`AGENTS.md` (Agent 1 provider line; "кроме Vision-критики" in the `LlmClient` section is no longer true), `research.md` (a note under recommendation 5 that REV-311 did it; the ADR's measured text stays), then `npm run docs:index`.

## Risks

- **Cost and time per audit.** `claude-opus-5` costs 5 / 25 USD per million tokens and thinks before answering, so an audit costs more and takes longer than with the old model. Not measured. If that matters, `claude-sonnet-5` (2 / 10) is in the same catalog, but choosing it for the critique alone needs a setting of its own.
- **Ratings differ from old ones.** Earlier real ratings came from another model or the CLI; repeatability figures measured on the CLI path are not affected.
