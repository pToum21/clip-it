import {
  deleteMentorKnowledgeEvent,
  updateMentorKnowledgeEvent,
} from "@clipsey/agent/mentor-knowledge";
import type { MentorEventKind } from "@clipsey/db";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const KINDS = new Set(["post", "reply", "repost", "quote", "like_signal"]);

/** PATCH edit text / kind / why for one knowledge event. */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    if (!id) {
      return NextResponse.json({ error: "id required" }, { status: 400 });
    }
    const body = (await request.json().catch(() => ({}))) as {
      text?: string | null;
      kind?: string;
      whyTag?: string | null;
      whyReason?: string | null;
    };

    if (body.kind !== undefined && !KINDS.has(body.kind)) {
      return NextResponse.json({ error: `invalid kind: ${body.kind}` }, { status: 400 });
    }

    const result = await updateMentorKnowledgeEvent(id, {
      text: body.text,
      kind: body.kind as MentorEventKind | undefined,
      whyTag: body.whyTag,
      whyReason: body.whyReason,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 404 });
    }
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Knowledge update failed" },
      { status: 500 },
    );
  }
}

/** DELETE remove one knowledge event from the training set. */
export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    if (!id) {
      return NextResponse.json({ error: "id required" }, { status: 400 });
    }
    const result = await deleteMentorKnowledgeEvent(id);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 404 });
    }
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Knowledge delete failed" },
      { status: 500 },
    );
  }
}
