// fetch with retries for network blips ("fetch failed", resets, DNS hiccups)
// and, for reads, a server's brief 502/503/504. A single blip used to sink
// the whole morning job. Looks up fetch at call time so tests can mock it.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const RETRY_STATUS = new Set([502, 503, 504]);

export async function fetchRetry(url, init = {}, { tries = 3, delay = 600 } = {}) {
  const read = !init.method || init.method === 'GET';
  let last;
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(delay * 2 ** (i - 1));
    try {
      const r = await globalThis.fetch(url, init);
      if (read && RETRY_STATUS.has(r.status) && i < tries - 1) { last = r; continue; }
      return r;
    } catch (e) {
      last = e;
      if (e?.name === 'AbortError') throw e;
    }
  }
  if (last instanceof Error) throw last;
  return last;
}
