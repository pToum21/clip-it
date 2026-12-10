import { getMentorObserveStatus } from "@clipsey/agent/mentor-status";
import { NextResponse } from "next/server";
import { workerFetch, workerUrl } from "@/lib/worker";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** GET observe status — always local DB (no Railway wake / no OpenAI). */
export async function GET(request: Request) {
  try {
    const ownedAccountId =
      new URL(request.url).searchParams.get("ownedAccountId") ?? undefined;
    return NextResponse.json(
      { ok: true, ...(await getMentorObserveStatus(ownedAccountId)) },
      {
        headers: {
          "cache-control": "no-store, no-cache, must-revalidate",
        },
      },
    );
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Mentor status failed" },
      { status: 500 },
    );
  }
}

/** POST run one observe ingest. `stream: true` returns NDJSON live logs (local path). */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      ownedAccountId?: string;
      limit?: number;
      stream?: boolean;
      /** Re-synthesize blended persona from existing events — no X scan. */
      refreshBriefsOnly?: boolean;
    };

    if (body.refreshBriefsOnly) {
      if (!body.ownedAccountId) {
        return NextResponse.json(
          { error: "ownedAccountId required for refreshBriefsOnly" },
          { status: 400 },
        );
      }
      const { refreshMentorBriefs } = await import("@clipsey/agent");
      await refreshMentorBriefs(body.ownedAccountId);
      return NextResponse.json({ ok: true, refreshedBriefs: true, via: "local" });
    }

    const wantStream = body.stream === true;

    // Streaming = local with live progress (worker can't stream progress into this UI easily).
    if (!wantStream && workerUrl()) {
      try {
        const res = await workerFetch("/brain/mentor-observe", {
          method: "POST",
          body: JSON.stringify({
            ownedAccountId: body.ownedAccountId,
            limit: body.limit,
          }),
          signal: AbortSignal.timeout(12_000),
          retries: 1,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) return NextResponse.json({ ...data, via: "worker" });
        console.warn("[mentor-observe] worker status", res.status, "— falling back locally");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn("[mentor-observe] worker skip —", msg.slice(0, 80), "— local fallback");
      }
    }

    // Load observe runner only on POST so GET/status stays free of OpenAI.
    const { runMentorObserveTick } = await import("@clipsey/agent");

    if (!wantStream) {
      const tick = await runMentorObserveTick({
        ownedAccountId: body.ownedAccountId,
        limit: body.limit,
      });
      return NextResponse.json({ ok: true, ...tick, via: "local" });
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (payload: Record<string, unknown>) => {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        };
        try {
          send({ type: "log", level: "info", message: "Local observe stream started" });
          const tick = await runMentorObserveTick({
            ownedAccountId: body.ownedAccountId,
            limit: body.limit,
            onProgress: (event) => {
              send({
                type: "log",
                level: event.level ?? "info",
                message: event.message,
              });
            },
          });
          send({ type: "done", ok: true, via: "local", ...tick });
        } catch (error) {
          send({
            type: "error",
            message: error instanceof Error ? error.message : "Mentor observe failed",
          });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-cache, no-transform",
      },
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Mentor observe failed" },
      { status: 500 },
    );
  }
}
