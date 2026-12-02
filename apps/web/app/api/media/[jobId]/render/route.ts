import { jobs } from "@clipsey/db";
import { downloadStorageObject } from "@clipsey/media";
import { eq } from "drizzle-orm";
import { readFile, stat } from "node:fs/promises";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET(
  _request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  try {
    const { jobId } = await context.params;
    const [job] = await db().select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

    // Prefer object storage (hosted), fall back to local disk (dev)
    if (job.payload.renderKey) {
      const buf = await downloadStorageObject(job.payload.renderKey);
      if (!buf) return NextResponse.json({ error: "Render missing in storage" }, { status: 404 });
      return new NextResponse(new Uint8Array(buf), {
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": String(buf.length),
          "Cache-Control": "private, max-age=60",
        },
      });
    }

    const renderPath = job.payload.renderPath;
    if (!renderPath) {
      return NextResponse.json({ error: "Render not found" }, { status: 404 });
    }

    const info = await stat(renderPath);
    const buf = await readFile(renderPath);

    return new NextResponse(buf, {
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(info.size),
        "Cache-Control": "private, max-age=60",
      },
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: "Failed to stream media" }, { status: 500 });
  }
}
