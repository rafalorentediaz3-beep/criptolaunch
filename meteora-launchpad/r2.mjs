import { randomUUID } from "node:crypto";

const { R2_ACCOUNT_ID, R2_BUCKET, R2_API_TOKEN, R2_PUBLIC_URL } = process.env;
export const r2Enabled = Boolean(R2_ACCOUNT_ID && R2_BUCKET && R2_API_TOKEN && R2_PUBLIC_URL);

export async function uploadR2Metadata(image, metadata) {
  const origin = new URL(R2_PUBLIC_URL);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error("R2_PUBLIC_URL must be a public HTTPS base URL.");
  }
  const base = R2_PUBLIC_URL.replace(/\/+$/, "");
  const prefix = `tokens/${randomUUID()}`;
  const imageKey = `${prefix}/image.${image.type.split("/")[1]}`;
  const jsonKey = `${prefix}/metadata.json`;
  const uri = `${base}/${jsonKey}`;
  if (Buffer.byteLength(uri) > 200) throw new Error("The public R2 metadata URL exceeds 200 bytes.");
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(R2_ACCOUNT_ID)}/r2/buckets/${encodeURIComponent(R2_BUCKET)}/objects/`;
  const json = JSON.stringify({ ...metadata, image: `${base}/${imageKey}` });

  for (const [key, body, contentType] of [[imageKey, image, image.type], [jsonKey, json, "application/json"]]) {
    const response = await fetch(endpoint + encodeURIComponent(key), {
      method: "PUT",
      headers: { Authorization: `Bearer ${R2_API_TOKEN}`, "Content-Type": contentType },
      body,
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`Cloudflare R2 rejected the upload (HTTP ${response.status}).`);
  }
  const [publicJson, publicImage] = await Promise.all([
    fetch(uri, { signal: AbortSignal.timeout(8000), redirect: "error" }),
    fetch(`${base}/${imageKey}`, { method: "HEAD", signal: AbortSignal.timeout(8000), redirect: "error" }),
  ]);
  if (!publicJson.ok || !publicImage.ok || !publicImage.headers.get("content-type")?.startsWith("image/") ||
      !publicJson.headers.get("content-type")?.includes("application/json") || await publicJson.text() !== json) {
    throw new Error("R2 uploaded the files, but the public domain did not serve the expected image and JSON.");
  }
  return uri;
}
