/**
 * Upload local media-data/renders/<jobId>/render.mp4 to S3 and set jobs.payload.renderKey.
 * Usage: node --env-file=.env scripts/migrate-renders-to-s3.mjs
 */
import { readdir, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { S3Client, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import postgres from "postgres";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const rendersRoot = path.join(root, "media-data", "renders");

function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name}`);
  return v;
}

const s3 = new S3Client({
  region: process.env.S3_REGION || "auto",
  endpoint: requireEnv("S3_ENDPOINT"),
  forcePathStyle: true,
  credentials: {
    accessKeyId: requireEnv("S3_ACCESS_KEY_ID"),
    secretAccessKey: requireEnv("S3_SECRET_ACCESS_KEY"),
  },
});
const bucket = requireEnv("S3_BUCKET");
const sql = postgres(requireEnv("DATABASE_URL"), { max: 2, ssl: "require" });

async function objectExists(key) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}

async function upload(key, filePath) {
  const info = await stat(filePath);
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: createReadStream(filePath),
      ContentType: "video/mp4",
      ContentLength: info.size,
    }),
  );
  return info.size;
}

async function main() {
  const dirs = await readdir(rendersRoot, { withFileTypes: true });
  const jobDirs = dirs.filter((d) => d.isDirectory()).map((d) => d.name);
  console.log(`Found ${jobDirs.length} local render folders`);

  let uploaded = 0;
  let skipped = 0;
  let missingFile = 0;
  let updated = 0;
  let noJob = 0;

  for (const jobId of jobDirs) {
    const filePath = path.join(rendersRoot, jobId, "render.mp4");
    try {
      await access(filePath);
    } catch {
      missingFile += 1;
      continue;
    }

    const key = `renders/${jobId}/render.mp4`;
    if (await objectExists(key)) {
      skipped += 1;
    } else {
      const bytes = await upload(key, filePath);
      uploaded += 1;
      console.log(`uploaded ${jobId} (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
    }

    const rows = await sql`
      update jobs
      set payload = jsonb_set(coalesce(payload, '{}'::jsonb), '{renderKey}', to_jsonb(${key}::text), true),
          updated_at = now()
      where id = ${jobId}::uuid
      returning id
    `;
    if (rows.length) updated += 1;
    else noJob += 1;
  }

  console.log(
    JSON.stringify({ uploaded, skipped, missingFile, updated, noJob, bucket }, null, 2),
  );
  await sql.end({ timeout: 1 });
}

main().catch(async (err) => {
  console.error(err);
  try {
    await sql.end({ timeout: 1 });
  } catch {
    /* ignore */
  }
  process.exit(1);
});
