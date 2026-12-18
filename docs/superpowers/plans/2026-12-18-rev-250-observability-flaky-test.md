# REV-250: the observability spec reads log lines by position and before they are written

- **Ticket:** [REV-250](https://linear.app/revamp-proect/issue/REV-250/flaky-test-observability-logs-a-5xx-as-error-and-an-unmatched-path-as) (Bug).
- **Branch:** `ymorpheus/rev-250-observability-flaky-test`.
- **Worktree:** `../Revamp-dev-rev250`.

## Findings (Opus, 18 December 2026)

### What happens

`requestLogger` (`apps/api/src/middlewares/observability.ts`) does two things on the response's `finish` event: it writes the log line and counts the request for Prometheus. Node emits `finish` when the socket write of the last chunk completes, which is a libuv callback. Supertest's `await request(app).get(…)` resolves when the client side has read the response, which is a separate I/O callback. On an idle machine the write callback almost always runs first. Under heavy load the two can swap, and then the test reads `lines` before the line of the request it just awaited has been pushed.

The spec relies on that ordering in five places:

| Test | What it assumes |
|---|---|
| "never logs a 43-character token segment" | `lines` has 1 entry right after the `await` |
| "writes one JSON line per request" | the same |
| **"logs a 5xx as error and an unmatched path as warn"** (the failure) | `lines[0]` is the 500 and `lines[1]` is the 404. If the 500's `finish` runs late, the 404's line lands first. That is exactly the failure seen on 29 November: `lines[0]` was `warn` / `unmatched` |
| "does not log the health probe or the metrics scrape" | `lines` is `[]` right after the `await`. This passes trivially if the health line simply hasn't been written yet, so the test proves nothing under load |
| GET /metrics "serves the Prometheus text format" | the counters of `/leads/1` and `/broken` already include those requests when `/metrics` renders |

### The middleware is not at fault

`routeLabel(req)` runs inside the `finish` handler. That is after Express has matched the route, and `/broken` answers without calling `next`, so `req.route` and `req.baseUrl` are both set by then. Logging and counting on `finish` is correct for production: the line has the final status and the full duration. No change goes to `observability.ts`.

### Reproduction

- 20 parallel runs of the file passed (load average about 3–6).
- A plain express + supertest loop of 7,000 request pairs saw no late `finish` on that load either.

The race is real but needs the extreme load of the original run (load average about 28). So the fix is proved deterministically instead (Change 2): a test sink that delays the first entry forces the bad order every time. The old assertions fail on it, and the new ones pass.

## Changes (test only: `apps/api/src/middlewares/__tests__/observability.spec.ts`)

### 1. Find entries by request, and wait for them

- Add `vi` to the vitest import.
- Add a helper next to `setup`:

  ```ts
  type Entry = Record<string, unknown>;

  /** The log line of the request to `path`: waits for it, because the middleware writes it on the response's `finish`, which can run after supertest has resolved (REV-250) */
  const entryFor = (lines: Entry[], path: string): Promise<Entry> =>
    vi.waitFor(() => {
      const entry = lines.find((line) => line.path === path);
      expect(entry).toBeDefined();
      return entry!;
    });
  ```

- **Token test:** `const entry = await entryFor(lines, '/api/v1/public/checks/:token')`. Assert on `entry`. Keep the "not contained" check across all lines: `expect(JSON.stringify(lines)).not.toContain(token)`. Replace the length check with `expect(lines.filter((l) => l.path === entry.path)).toHaveLength(1)`.
- **One-line test:** the same pattern with `/api/v1/leads/abc123`. The `secret` check runs over `JSON.stringify(lines)`. Keep the `toHaveLength(1)` intent as a filter on the path, as above.
- **5xx/unmatched test:** `entryFor(lines, '/api/v1/broken')` and `entryFor(lines, '/nope/with/ids/123')`, each with its own `toMatchObject`. No index anywhere.
- **Quiet-paths test:** after both requests, wait until both have been counted, because counting and logging happen in the same `finish` callback:

  ```ts
  await vi.waitFor(async () => {
    const text = await registry.render();
    expect(text).toContain('route="/api/v1/health",status="200"} 1');
    expect(text).toContain('route="/metrics",status="200"} 1');
  });
  expect(lines).toEqual([]);
  ```

  Take `registry` from `setup()`. Check the exact label text against what `render()` prints before relying on it (label order is `method`, `route`, `status`). The `/metrics` scrape inside the wait itself goes through `registry.render()` directly, not through HTTP, so it adds no request.
- **GET /metrics test:** before `request(app).get('/metrics')`, `await entryFor(lines, '/api/v1/leads/1')` and `await entryFor(lines, '/api/v1/broken')`, with `lines` taken from `setup()`. A logged line means that request's counter has been incremented.
- `routeLabel` unit test and "is not part of the guarded API routes": unchanged. The second only checks that a metric name exists, which is registered when the app is created.

### 2. A test that forces the late-`finish` order

Let `setup` take an option that delays the first log write, which is what a late `finish` does:

```ts
const setup = ({ delayFirstWriteMs = 0 }: { delayFirstWriteMs?: number } = {}) => {
  const lines: Entry[] = [];
  let writes = 0;
  const logger = createLogger({
    service: 'api',
    format: 'json',
    write: (_level, line) => {
      const entry = JSON.parse(line) as Entry;
      if (writes++ === 0 && delayFirstWriteMs > 0) setTimeout(() => lines.push(entry), delayFirstWriteMs);
      else lines.push(entry);
    },
  });
  …
```

New test in `request logging`:

> "matches each line to its request when the first one is written late (REV-250)"

- `setup({ delayFirstWriteMs: 50 })`;
- GET `/api/v1/broken`, then GET `/nope/with/ids/123`;
- `entryFor` each and assert both `toMatchObject` as in the 5xx test;
- then `await vi.waitFor(() => expect(lines).toHaveLength(2))`, and assert that `lines[0]!.path` is `/nope/with/ids/123`. This proves the delay really reordered the lines, so the test can't pass by accident.

**Before committing**, check that the old assertions fail against this setup: temporarily put `expect(lines[0]).toMatchObject({ level: 'error' })` in the new test, see it fail, then remove it. Say in the report that you did this. Don't commit it.

### 3. Nothing else

- No change to `observability.ts`, to other specs or to the AGENTS files. Opus updates Revamp-docs after the merge.
- If a test outside this file turns out to read `finish`-written state the same way, report it and don't fix it here.

## Verification

1. **The file alone:** `npx vitest run apps/api/src/middlewares/__tests__/observability.spec.ts`, from the worktree root, passes.
2. **Under load, 20 parallel runs:**
   - Start CPU burners in the background and record their PIDs: 8 × `node -e "for(;;){}" &`, storing `$!` each time.
   - Launch 20 runs of the file in parallel, each writing to its own log in the scratchpad, then `wait` for them.
   - Kill **only the PIDs you recorded**. Never `pkill` or `killall` by name.
   - Report the pass count (must be 20/20) and the load average during the run (`uptime`).
3. **Gates, all from the worktree root:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint` (0 errors, 9 warnings as on `main`);
   - `npm test`;
   - `npm run build`.

   No `test:e2e`: the change is test-only and touches no dashboard, sign-in or review code.
4. **Commit:** `fix(REV-250): observability spec finds log lines by request and waits for them`, with the Sonnet co-author line.

## Hard rules for the implementer

- Work only in `../Revamp-dev-rev250` on this branch. Never `git stash`, never `npm ci` in the main checkout, never read `.env`.
- Use foreground or background Bash only, never Monitor. Kill only the PIDs you started.
- Temp files go in `/private/tmp/claude-501/s/294128955918/scratchpad`.
- Don't push and don't touch Linear. Report every deviation from this plan.
