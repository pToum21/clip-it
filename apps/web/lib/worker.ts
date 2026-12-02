/** When WORKER_URL is set, web delegates watch control to the Railway worker. */

export function workerUrl() {
  return process.env.WORKER_URL?.replace(/\/$/, "") || null;
}

/** Railway Serverless cold boots can 502 on the first hit — retry a few times. */
export async function workerFetch(path: string, init?: RequestInit) {
  const base = workerUrl();
  if (!base) throw new Error("WORKER_URL is not configured");
  const headers = new Headers(init?.headers);
  headers.set("content-type", "application/json");
  if (process.env.WORKER_SHARED_SECRET) {
    headers.set("x-clipsey-worker-key", process.env.WORKER_SHARED_SECRET);
  }

  const url = `${base}${path}`;
  let last: Response | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    last = await fetch(url, { ...init, headers });
    // Wake-from-sleep: 502/503/504 are common until the container is ready
    if (![502, 503, 504].includes(last.status)) return last;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  return last!;
}
