// REV-276: the public check after a deploy. Plain Node, no dependencies (like the other scripts).

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One try: returns null when the site passes, else the reason for the log line */
async function tryOnce(url, release, timeoutMs, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    return `no answer (${error?.cause?.code ?? error?.name ?? 'error'})`;
  }
  if (res.status !== 200) return String(res.status);
  let body;
  try {
    body = await res.json();
  } catch {
    return 'body is not JSON';
  }
  if (body?.status !== 'ok') return `status ${String(body?.status)}`;
  if (body.release !== release) return `release ${String(body.release)} instead of ${release}`;
  return null;
}

/** Passes only on HTTP 200, `status: 'ok'` and the expected `release`; retries `retries` times, `delayMs` apart */
export async function smokeCheck({
  url,
  release,
  retries = 12,
  delayMs = 5000,
  timeoutMs = 10_000,
  log = console.log,
  fetchImpl = fetch,
}) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    const failure = await tryOnce(url, release, timeoutMs, fetchImpl);
    if (failure === null) {
      log(`try ${attempt}/${retries}: ok, release ${release}`);
      return true;
    }
    log(`try ${attempt}/${retries}: ${failure}`);
    if (attempt < retries) await sleep(delayMs);
  }
  return false;
}
