import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTools } from "@clipsey/media";
import { runWatchCycle } from "@clipsey/agent";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
process.env.CLIPSEY_ROOT = repoRoot;
async function main() {
    await assertTools();
    const ownedAccountId = process.argv[2];
    const result = await runWatchCycle({
        ownedAccountId,
        limitPerSource: Number(process.env.LIMIT_PER_SOURCE ?? 2),
        repoRoot,
    });
    console.log(JSON.stringify(result, null, 2));
}
main().catch((err) => {
    console.error(err);
    process.exit(1);
});
