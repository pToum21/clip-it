import path from "node:path";
import { startWatch } from "@clipsey/agent";
import { assertTools } from "@clipsey/media";
import { NextResponse } from "next/server";
import { workerFetch, workerUrl } from "@/lib/worker";

export const maxDuration = 30;

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      ownedAccountId?: string;
      limitPerSource?: number;
    };

    // Hosted: delegate to always-on worker
    if (workerUrl()) {
      const res = await workerFetch("/watch/run", {
        method: "POST",
        body: JSON.stringify(body),
      });
      const data = await res.json();
      return NextResponse.json(data, { status: res.status });
    }

    // Local/dev: run in this Node process
    await assertTools();
    const repoRoot = path.resolve(process.cwd(), "../..");
    process.env.CLIPSEY_ROOT = repoRoot;

    const started = startWatch({
      ownedAccountId: body.ownedAccountId,
      limitPerSource: body.limitPerSource ?? Number(process.env.LIMIT_PER_SOURCE ?? 20),
      repoRoot,
    });

    return NextResponse.json(
      { ok: true, background: true, ...started },
      { status: started.alreadyRunning ? 200 : 202 },
    );
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Watch cycle failed" },
      { status: 500 },
    );
  }
}
