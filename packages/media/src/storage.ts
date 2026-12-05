import { readFile } from "node:fs/promises";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export type StoredObject = {
  key: string;
  bucket: string;
};

function s3Configured() {
  return Boolean(
    process.env.S3_BUCKET &&
      process.env.S3_ACCESS_KEY_ID &&
      process.env.S3_SECRET_ACCESS_KEY &&
      process.env.S3_ENDPOINT,
  );
}

function client() {
  return new S3Client({
    region: process.env.S3_REGION || "auto",
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
    },
  });
}

export function objectStorageEnabled() {
  return s3Configured();
}

export async function uploadFileToStorage(input: {
  key: string;
  filePath: string;
  contentType?: string;
}): Promise<StoredObject | null> {
  if (!s3Configured()) return null;
  const body = await readFile(input.filePath);
  const bucket = process.env.S3_BUCKET!;
  await client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: input.key,
      Body: body,
      ContentType: input.contentType ?? "application/octet-stream",
    }),
  );
  return { key: input.key, bucket };
}

export async function downloadStorageObject(key: string): Promise<Buffer | null> {
  if (!s3Configured()) return null;
  const out = await client().send(
    new GetObjectCommand({
      Bucket: process.env.S3_BUCKET!,
      Key: key,
    }),
  );
  const bytes = await out.Body?.transformToByteArray();
  return bytes ? Buffer.from(bytes) : null;
}

/**
 * Browser-ready temporary GET URL so video bytes never pass through Vercel Functions.
 * Default expiry 1h — long enough for Approvals/History playback.
 */
export async function getSignedStorageUrl(
  key: string,
  expiresInSeconds = 60 * 60,
): Promise<string | null> {
  if (!s3Configured() || !key.trim()) return null;
  // Runtime-compatible; pnpm may hoist mismatched @smithy/types across AWS SDK pkgs.
  const sign = getSignedUrl as unknown as (
    c: unknown,
    command: unknown,
    opts: { expiresIn: number },
  ) => Promise<string>;
  return sign(
    client(),
    new GetObjectCommand({
      Bucket: process.env.S3_BUCKET!,
      Key: key,
      ResponseContentType: "video/mp4",
      ResponseContentDisposition: "inline",
    }),
    { expiresIn: Math.max(60, Math.min(expiresInSeconds, 60 * 60 * 12)) },
  );
}
