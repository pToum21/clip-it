/** When WORKER_URL is set, web delegates watch control to the always-on worker. */

export function workerUrl() {
  return process.env.WORKER_URL?.replace(/\/$/, "") || null;
}

export async function workerFetch(path: string, init?: RequestInit) {
  const base = workerUrl();
  if (!base) throw new Error("WORKER_URL is not configured");
  const headers = new Headers(init?.headers);
  headers.set("content-type", "application/json");
  if (process.env.WORKER_SHARED_SECRET) {
    headers.set("x-clipsey-worker-key", process.env.WORKER_SHARED_SECRET);
  }
  return fetch(`${base}${path}`, { ...init, headers });
}
