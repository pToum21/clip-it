import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { getDb, mentorActionProposals, mentorEvents, ownedAccounts, sourceAccounts } from "@clipsey/db";
import { downloadYoutubeVideo } from "@clipsey/media";
import { publishXAction, publishXVideo } from "@clipsey/platforms";
import { xStatusUrl } from "./mentor-rag";
import {
  getMentorActionProposal,
  markMentorActionFailed,
  markMentorActionPublished,
} from "./mentor-act";

/** Map X/self-serve API failures into actionable UI errors. */
function friendlyPublishError(raw: string, kind: string) {
  const text = raw.toLowerCase();
  if (
    text.includes("only reply to or quote") ||
    text.includes("not-authorized-for-resource") ||
    (text.includes("403") && (kind === "reply" || kind === "quote"))
  ) {
    return (
      "X API blocked this reply/quote (self-serve tiers only allow replies when that author @mentioned you, or quotes of your posts). " +
      "Use /PROPOSE for original posts or reposts, or reply only to tweets that mention your handle."
    );
  }
  if (text.includes("quote") && text.includes("403")) {
    return "X API blocked this quote on your access tier. Prefer an original post or a repost.";
  }
  return raw;
}

/** Publish an approved mentor action proposal via the owned account's X OAuth. */
export async function publishMentorActionProposal(proposalId: string) {
  const db = getDb();
  const proposal = await getMentorActionProposal(proposalId);
  if (!proposal) throw new Error("proposal not found");
  if (proposal.state === "published") {
    return { ok: true as const, alreadyPublished: true, postId: proposal.publishedExternalId };
  }
  if (proposal.state === "skipped" || proposal.state === "rejected") {
    throw new Error("proposal was dismissed");
  }
  if (!["awaiting_approval", "approved", "failed"].includes(proposal.state)) {
    throw new Error(`cannot publish from state ${proposal.state}`);
  }

  const [owned] = await db
    .select()
    .from(ownedAccounts)
    .where(eq(ownedAccounts.id, proposal.ownedAccountId))
    .limit(1);
  if (!owned?.oauthTokens?.accessToken) {
    throw new Error("Connect X OAuth on Accounts before posting");
  }

  await db
    .update(mentorActionProposals)
    .set({ state: "publishing", updatedAt: new Date(), error: null })
    .where(eq(mentorActionProposals.id, proposalId));

  const tmpRoot = path.join(os.tmpdir(), "clipsey-mentor-pub", proposalId);
  try {
    let tokens = owned.oauthTokens;
    let postId: string | null = null;

    const mediaEventId = proposal.contextJson?.mediaEventId;
    const needsMedia = Boolean(proposal.contextJson?.needsMedia && mediaEventId);

    if (needsMedia && proposal.kind === "post") {
      let mediaExternalId = proposal.contextJson?.mediaExternalId;
      let mediaHandle = proposal.contextJson?.mediaHandle;
      if (!mediaExternalId && mediaEventId) {
        const [ev] = await db
          .select({
            externalId: mentorEvents.externalId,
            handle: sourceAccounts.handle,
            hasMedia: mentorEvents.hasMedia,
          })
          .from(mentorEvents)
          .innerJoin(sourceAccounts, eq(sourceAccounts.id, mentorEvents.mentorSourceId))
          .where(eq(mentorEvents.id, mediaEventId))
          .limit(1);
        if (!ev?.hasMedia) throw new Error("Selected KB cite has no media to attach");
        mediaExternalId = ev.externalId;
        mediaHandle = ev.handle;
      }
      if (!mediaExternalId) throw new Error("Missing media tweet id for attachment");

      const statusUrl =
        xStatusUrl(mediaHandle, mediaExternalId) ?? `https://x.com/i/status/${mediaExternalId}`;

      await mkdir(tmpRoot, { recursive: true });
      const downloaded = await downloadYoutubeVideo(
        statusUrl,
        tmpRoot,
        "attach",
        undefined,
        { maxDurationSeconds: Number(process.env.MAX_CLIP_DURATION_SECONDS ?? 90) },
      );

      const published = await publishXVideo({
        tokens,
        filePath: downloaded,
        text: proposal.draftText?.trim() || " ",
      });
      tokens = published.tokens;
      postId = published.postId;
    } else {
      const result = await publishXAction({
        tokens,
        kind: proposal.kind,
        text: proposal.draftText,
        targetExternalId: proposal.targetExternalId,
      });
      tokens = result.tokens;
      postId = result.postId;
    }

    await db
      .update(ownedAccounts)
      .set({ oauthTokens: tokens, updatedAt: new Date() })
      .where(eq(ownedAccounts.id, owned.id));

    const updated = await markMentorActionPublished(proposalId, postId, { via: "api" });
    return {
      ok: true as const,
      alreadyPublished: false,
      postId,
      proposal: updated,
      attachedMedia: needsMedia,
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const message = friendlyPublishError(raw, proposal.kind);
    await markMentorActionFailed(proposalId, message);
    throw new Error(message);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}
