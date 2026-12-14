import { updateBlendedMentorBrief } from "@clipsey/agent/mentor-brief";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** PATCH blended persona brief fields from Knowledge training lab. */
export async function PATCH(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      ownedAccountId?: string;
      summary?: string | null;
      longDescription?: string | null;
      voiceTraits?: string[];
      topics?: string[];
      toneNotes?: string[];
      contentMixNotes?: string[];
      quoteStyleNotes?: string[];
      replyStyleNotes?: string[];
      ownThreadReplyNotes?: string[];
      avoidNotes?: string[];
      tweakHints?: string[];
      sampleHooks?: string[];
      cadence?: {
        postsPerDay?: number;
        quotesPerDay?: number;
        repostsPerDay?: number;
        repliesPerDay?: number;
        peakHoursEt?: number[];
        mediaShare?: number;
        sampleDays?: number;
        eventCount?: number;
      };
    };

    if (!body.ownedAccountId?.trim()) {
      return NextResponse.json({ error: "ownedAccountId required" }, { status: 400 });
    }

    const result = await updateBlendedMentorBrief(body.ownedAccountId.trim(), {
      summary: body.summary,
      longDescription: body.longDescription,
      voiceTraits: body.voiceTraits,
      topics: body.topics,
      toneNotes: body.toneNotes,
      contentMixNotes: body.contentMixNotes,
      quoteStyleNotes: body.quoteStyleNotes,
      replyStyleNotes: body.replyStyleNotes,
      ownThreadReplyNotes: body.ownThreadReplyNotes,
      avoidNotes: body.avoidNotes,
      tweakHints: body.tweakHints,
      sampleHooks: body.sampleHooks,
      cadence: body.cadence,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 404 });
    }

    return NextResponse.json(result, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Brief update failed" },
      { status: 500 },
    );
  }
}
