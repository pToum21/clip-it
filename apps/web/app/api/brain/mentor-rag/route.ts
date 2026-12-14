import {
  backfillMentorEmbeddings,
  retrieveMentorContext,
} from "@clipsey/agent/mentor-rag";
import { NextResponse } from "next/server";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** POST retrieve KB context, or backfill embeddings. */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      ownedAccountId?: string;
      query?: string;
      limit?: number;
      backfill?: boolean;
      backfillLimit?: number;
    };

    if (body.backfill) {
      const result = await backfillMentorEmbeddings({
        ownedAccountId: body.ownedAccountId,
        limit: body.backfillLimit,
      });
      return NextResponse.json(
        { ok: true, ...result },
        { headers: { "cache-control": "no-store" } },
      );
    }

    if (!body.ownedAccountId?.trim() || !body.query?.trim()) {
      return NextResponse.json(
        { error: "ownedAccountId and query required" },
        { status: 400 },
      );
    }

    const result = await retrieveMentorContext({
      ownedAccountId: body.ownedAccountId.trim(),
      query: body.query.trim(),
      limit: body.limit,
    });
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "RAG failed" },
      { status: 500 },
    );
  }
}
