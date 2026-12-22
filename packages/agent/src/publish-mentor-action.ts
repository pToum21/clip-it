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

/** Lazy — Playwright must not load in the Next.js web bundle. */
async function loadXBrowser() {
  return import("@clipsey/platforms/x-browser");
}

function targetStatusUrl(proposal: {
  targetExternalId: string | null;
  contextJson?: {
    targetUrl?: string;
    targetAuthorHandle?: string;
  } | null;
}) {
  return (
    proposal.contextJson?.targetUrl ||
    xStatusUrl(proposal.contextJson?.targetAuthorHandle, proposal.targetExternalId) ||
    (proposal.targetExternalId ? `https://x.com/i/status/${proposal.targetExternalId}` : null)
  );
}

function isApiSummonBlock(err: unknown) {
  const text = err instanceof Error ? err.message : String(err);
  return (
    /only reply to or quote/i.test(text) ||
    /not-authorized-for-resource/i.test(text) ||
    (/403/.test(text) && /reply|quote/i.test(text))
  );
}

/** Map X/self-serve API failures into actionable UI errors. */
function friendlyPublishError(raw: string, kind: string) {
  const text = raw.toLowerCase();
  if (
    text.includes("credits depleted") ||
    (text.includes("402") && text.includes("payment"))
  ) {
    return "X API credits depleted — top up or wait for reset at https://console.x.com (posts/reposts/media upload use the API).";
  }
  if (
    text.includes("x video download failed") ||
    text.includes("video download failed") ||
    text.includes("download failed")
  ) {
    return "Couldn’t download that clip. Try another draft, or /POST LIVE as text-only.";
  }
  if (
    text.includes("only reply to or quote") ||
    text.includes("not-authorized-for-resource") ||
    (text.includes("403") && (kind === "reply" || kind === "quote"))
  ) {
    return (
      "X API blocked this reply/quote. Browser publish also failed or is not configured — set X_COOKIES (logged-in Netscape jar with auth_token) on the worker."
    );
  }
  if (text.includes("auth_token") || text.includes("cookie session expired")) {
    return raw;
  }
  if (text.includes("quote") && text.includes("403")) {
    return "X API blocked this quote. Browser publish needs X_COOKIES on the worker.";
  }
  if (text.includes("daily limit") || text.includes("(344)")) {
    return "X daily post limit reached — this did not go live. Wait for the limit to reset, then /POST LIVE again.";
  }
  return raw;
}

function shouldUseBrowserFirst(kind: string) {
  // Self-serve API blocks cold reply/quote — browser first for both.
  return kind === "quote" || kind === "reply";
}

const STALE_PUBLISHING_MS = Number(process.env.PUBLISH_STALE_MS) || 90_000;

async function withDbRetry<T>(label: string, fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[publish-mentor-action] ${label} attempt ${i}/${attempts} failed: ${msg}`);
      if (i < attempts) await new Promise((r) => setTimeout(r, 400 * i));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Publish an approved mentor action proposal via API and/or browser session. */
export async function publishMentorActionProposal(proposalId: string) {
  const db = getDb();
  const proposal = await getMentorActionProposal(proposalId);
  if (!proposal) throw new Error("proposal not found");
  if (proposal.state === "published") {
    return {
      ok: true as const,
      alreadyPublished: true,
      postId: proposal.publishedExternalId,
      publishedUrl: xStatusUrl(null, proposal.publishedExternalId),
    };
  }
  if (
    proposal.state === "skipped" ||
    proposal.state === "rejected" ||
    proposal.state === "needs_work"
  ) {
    throw new Error("proposal was dismissed");
  }
  if (proposal.state === "publishing") {
    const age = Date.now() - new Date(proposal.updatedAt).getTime();
    if (age < STALE_PUBLISHING_MS) {
      throw new Error(
        "Publish already in progress. If it already landed on X, use /MARK AS POSTED.",
      );
    }
    console.warn(
      `[publish-mentor-action] reclaiming stale publishing state id=${proposalId} ageMs=${age}`,
    );
  } else if (!["awaiting_approval", "approved", "failed"].includes(proposal.state)) {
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

  console.log(
    `[publish-mentor-action] start id=${proposalId} kind=${proposal.kind} stateWas=${proposal.state}`,
  );

  const tmpRoot = path.join(os.tmpdir(), "clipsey-mentor-pub", proposalId);
  let postId: string | null = null;
  let via: "api" | "browser" = "api";
  try {
    let tokens = owned.oauthTokens;

    const mediaEventId = proposal.contextJson?.mediaEventId;
    const mediaSourceUrl = proposal.contextJson?.mediaSourceUrl?.trim() || "";
    const needsMedia = Boolean(
      proposal.contextJson?.needsMedia && (mediaEventId || mediaSourceUrl),
    );

    if (needsMedia && proposal.kind === "post") {
      let statusUrl = mediaSourceUrl;
      let mediaExternalId = proposal.contextJson?.mediaExternalId;
      let mediaHandle = proposal.contextJson?.mediaHandle;
      if (!statusUrl && !mediaExternalId && mediaEventId) {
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
      if (!statusUrl) {
        if (!mediaExternalId) throw new Error("Missing media URL for attachment");
        statusUrl =
          xStatusUrl(mediaHandle, mediaExternalId) ?? `https://x.com/i/status/${mediaExternalId}`;
      }

      await mkdir(tmpRoot, { recursive: true });
      const streamClip = Boolean(mediaSourceUrl);
      const downloaded = await downloadYoutubeVideo(
        statusUrl,
        tmpRoot,
        "attach",
        undefined,
        {
          maxDurationSeconds: streamClip
            ? Number(process.env.MAX_STREAM_CLIP_DURATION_SECONDS ?? 140)
            : Number(process.env.MAX_CLIP_DURATION_SECONDS ?? 90),
        },
      );

      const published = await publishXVideo({
        tokens,
        filePath: downloaded,
        text: proposal.draftText?.trim() || " ",
      });
      tokens = published.tokens;
      postId = published.postId;
      via = "api";
    } else if (proposal.kind === "post" || proposal.kind === "repost") {
      const result = await publishXAction({
        tokens,
        kind: proposal.kind,
        text: proposal.draftText,
        targetExternalId: proposal.targetExternalId,
      });
      tokens = result.tokens;
      postId = result.postId;
      via = "api";
    } else if (proposal.kind === "reply" || proposal.kind === "quote") {
      const statusUrl = targetStatusUrl(proposal);
      if (!statusUrl) throw new Error("Missing target URL for reply/quote");
      const draft = proposal.draftText?.trim() || "";
      if (!draft) throw new Error("draft text required for reply/quote");

      const tryBrowser = async () => {
        const { publishXViaBrowser, xBrowserPublishConfigured } = await loadXBrowser();
        if (!xBrowserPublishConfigured()) {
          throw new Error(
            "Browser publish not configured — set X_COOKIES (Netscape jar with auth_token) on the worker",
          );
        }
        let settleEarly!: () => void;
        const earlyGate = new Promise<void>((resolve) => {
          settleEarly = resolve;
        });
        const browserPromise = publishXViaBrowser({
          kind: proposal.kind as "reply" | "quote",
          text: draft,
          targetUrl: statusUrl,
          // Clear PUBLISHING the instant CreateTweet fires — response parse / browser
          // teardown / Neon blips were leaving the UI stuck even when the tweet lived.
          onCreateTweet: async ({ postId: earlyId, phase }) => {
            if (earlyId) postId = earlyId;
            via = "browser";
            console.log(
              `[publish-mentor-action] early mark published id=${proposalId} phase=${phase} postId=${earlyId ?? "null"}`,
            );
            await withDbRetry(`markPublished-early-${phase}`, () =>
              markMentorActionPublished(proposalId, earlyId ?? postId, { via: "browser" }),
            );
            // Unblock HTTP once we have an id, or shortly after request so UI can poll.
            if (earlyId || phase === "response") settleEarly();
            else setTimeout(settleEarly, 4_000);
          },
        });
        // Return to the client as soon as X accepted — don't wait on browser teardown.
        await Promise.race([
          browserPromise,
          earlyGate.then(async () => {
            const deadline = Date.now() + 12_000;
            while (!postId && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 300));
            }
          }),
        ]);
        void browserPromise
          .then((browserResult) => {
            if (browserResult.postId && !postId) postId = browserResult.postId;
          })
          .catch((err) => {
            console.warn(
              "[publish-mentor-action] browser teardown after early return",
              err instanceof Error ? err.message : err,
            );
          });
        via = "browser";
      };

      if (shouldUseBrowserFirst(proposal.kind)) {
        await tryBrowser();
      } else {
        // Summoned reply path only (if browser-first is disabled).
        try {
          const result = await publishXAction({
            tokens,
            kind: "reply",
            text: draft,
            targetExternalId: proposal.targetExternalId,
          });
          tokens = result.tokens;
          postId = result.postId;
          via = "api";
        } catch (err) {
          if (!isApiSummonBlock(err)) throw err;
          console.warn(
            "[publish-mentor-action] API reply blocked — falling back to browser",
            err instanceof Error ? err.message : err,
          );
          await tryBrowser();
        }
      }
    } else {
      throw new Error(`unsupported kind ${proposal.kind}`);
    }

    // Mark published before token refresh — a crash after X accepts the post
    // must not leave the queue stuck on PUBLISHING. Retry through Neon blips.
    const updated = await withDbRetry("markPublished", () =>
      markMentorActionPublished(proposalId, postId, { via }),
    );
    console.log(
      `[publish-mentor-action] published id=${proposalId} via=${via} postId=${postId ?? "null"}`,
    );

    await db
      .update(ownedAccounts)
      .set({ oauthTokens: tokens, updatedAt: new Date() })
      .where(eq(ownedAccounts.id, owned.id))
      .catch((err) => {
        console.warn(
          "[publish-mentor-action] token refresh after publish failed",
          err instanceof Error ? err.message : err,
        );
      });

    const publishedUrl = xStatusUrl(null, postId);
    return {
      ok: true as const,
      alreadyPublished: false,
      postId,
      publishedUrl,
      proposal: updated,
      attachedMedia: needsMedia,
      via,
    };
  } catch (err) {
    // Tweet may have landed on X even if confirmation/cleanup threw.
    if (postId) {
      console.warn(
        `[publish-mentor-action] postId=${postId} set but later step failed — marking published anyway`,
        err instanceof Error ? err.message : err,
      );
      const updated = await withDbRetry("markPublished-after-error", () =>
        markMentorActionPublished(proposalId, postId, { via }),
      );
      return {
        ok: true as const,
        alreadyPublished: false,
        postId,
        publishedUrl: xStatusUrl(null, postId),
        proposal: updated,
        attachedMedia: false,
        via,
      };
    }
    const raw = err instanceof Error ? err.message : String(err);
    const message = friendlyPublishError(raw, proposal.kind);
    await withDbRetry("markFailed", () => markMentorActionFailed(proposalId, message)).catch(
      (markErr) => {
        console.warn(
          "[publish-mentor-action] markFailed failed",
          markErr instanceof Error ? markErr.message : markErr,
        );
      },
    );
    throw new Error(message);
  } finally {
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    // Never leave the row stuck on PUBLISHING if the request died mid-flight.
    // If CreateTweet already marked published, leave it alone.
    try {
      const current = await withDbRetry("read-for-cleanup", () =>
        getMentorActionProposal(proposalId),
      );
      if (current?.state === "published") return;
      if (current?.state === "publishing" && postId) {
        await withDbRetry("markPublished-cleanup", () =>
          markMentorActionPublished(proposalId, postId, { via }),
        );
        return;
      }
      if (current?.state === "publishing") {
        await withDbRetry("markFailed-cleanup", () =>
          markMentorActionFailed(
            proposalId,
            "Publish ended without confirmation — if it landed on X, use /MARK AS POSTED",
          ),
        );
      }
    } catch (cleanupErr) {
      console.warn(
        "[publish-mentor-action] publishing cleanup failed",
        cleanupErr instanceof Error ? cleanupErr.message : cleanupErr,
      );
    }
  }
}
