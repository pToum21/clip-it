import "dotenv/config";
import { getMentorObserveStatus, observeMentorsForOwned } from "@clipsey/agent";

const status = await getMentorObserveStatus();
const x = status.accounts.find((a) => a.handle.toLowerCase().includes("throwseidon"));
if (!x) {
  console.error("No @Throwseidon X account found");
  process.exit(1);
}

console.log(
  "before",
  JSON.stringify({
    day: x.observeDayLabel,
    events: x.eventCount,
    mentors: x.mentors.length,
  }),
);

const result = await observeMentorsForOwned(x.ownedAccountId, { limit: 25 });
console.log("result", JSON.stringify(result, null, 2));

const after = await getMentorObserveStatus(x.ownedAccountId);
const a = after.accounts[0];
console.log(
  "after",
  JSON.stringify(
    {
      day: a?.observeDayLabel,
      events: a?.eventCount,
      mentors: a?.mentors.map((m) => ({ handle: m.handle, events: m.eventCount })),
      summary: a?.blendedBrief?.summary?.slice(0, 200),
      why: a?.blendedBrief?.topWhyTags?.slice(0, 5),
    },
    null,
    2,
  ),
);
