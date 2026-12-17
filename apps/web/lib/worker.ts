/** When WORKER_URL is set, web delegates watch control to the Railway worker. */

export function workerUrl() {
  return process.env.WORKER_URL?.replace(/\/$/, "") || null;
}

/**
 * Prefer a local worker for /POST LIVE (Playwright + X_COOKIES).
 * Falls back to WORKER_URL (Railway) when unset.
 */
export function workerPublishUrl() {
  return process.env.WORKER_PUBLISH_URL?.replace(/\/$/, "") || workerUrl();
}

type WorkerFetchInit = RequestInit & { retries?: number; baseUrl?: string | null };

/** Railway cold boots can 502 — retry a few times unless caller sets retries. */
export async function workerFetch(path: string, init?: WorkerFetchInit) {
  const base = init?.baseUrl?.replace(/\/$/, "") || workerUrl();
  if (!base) throw new Error("WORKER_URL is not configured");
  const retries = Math.max(1, init?.retries ?? 4);
  const headers = new Headers(init?.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  if (process.env.WORKER_SHARED_SECRET) {
    headers.set("x-clipsey-worker-key", process.env.WORKER_SHARED_SECRET);
  }

  const fetchInit: RequestInit = { ...(init ?? {}) };
  delete (fetchInit as { retries?: number }).retries;
  delete (fetchInit as { baseUrl?: string | null }).baseUrl;

  const url = `${base}${path}`;
  let last: Response | undefined;
  for (let attempt = 0; attempt < retries; attempt++) {
    last = await fetch(url, { ...fetchInit, headers });
    // Wake-from-sleep: 502/503/504 are common until the container is ready
    if (![502, 503, 504].includes(last.status)) return last;
    if (attempt < retries - 1) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  return last!;
}
