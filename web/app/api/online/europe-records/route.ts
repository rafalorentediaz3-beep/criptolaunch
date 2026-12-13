import { database } from "@/server/postgres";
import { publishEuropeRecords, readEuropeRecords, verifyEuropeRecords } from "@/server/europe-records";

export const runtime = "nodejs";
export const preferredRegion = "iad1";
let pool: ReturnType<typeof database> | undefined;

export async function POST(request: Request) {
  const configured = process.env.EUROPE_RECORD_PUBLIC_KEY;
  const signature = request.headers.get("x-football-heads-signature");
  if (!configured || !signature || !/^[a-f0-9]{128}$/.test(signature)) return new Response(null, { status: 401 });
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 16_384) { void reader.cancel(); return new Response(null, { status: 413 }); }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks, length);
  if (!verifyEuropeRecords(body, signature, configured)) return new Response(null, { status: 401 });
  let records;
  try { records = readEuropeRecords(JSON.parse(body.toString("utf8"))); }
  catch { return new Response(null, { status: 400 }); }
  try {
    await publishEuropeRecords(pool ??= database(), records);
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
