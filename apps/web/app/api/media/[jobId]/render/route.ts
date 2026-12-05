import { jobs } from "@clipsey/db";
import { getSignedStorageUrl, objectStorageEnabled } from "@clipsey/media";
import { eq } from "drizzle-orm";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

/**
 * Playback entrypoint.
 * Hosted: 302 → short-lived signed S3 URL (video bytes bypass Vercel = no Fast Origin Transfer).
 * Local-only renders: stream from disk (dev).
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  try {
    const { jobId } = await context.params;
    const [job] = await db().select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    if (job.payload.renderKey && objectStorageEnabled()) {
      const signed = await getSignedStorageUrl(job.payload.renderKey, 60 * 60);
      if (!signed) {
        return NextResponse.json({ error: "Could not sign render URL" }, { status: 502 });
      }
      return NextResponse.redirect(signed, 302);
    }

    // Dev / legacy: local renderPath only — never buffer S3 through the function.
    const renderPath = job.payload.renderPath;
    if (!renderPath) {
      return NextResponse.json({ error: "Render not found" }, { status: 404 });
    }

    const info = await stat(renderPath);
    const stream = createReadStream(renderPath);
    return new NextResponse(stream as unknown as BodyInit, {
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(info.size),
        "Cache-Control": "private, max-age=60",
      },
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Failed to resolve media" }, { status: 500 });
  }
}
