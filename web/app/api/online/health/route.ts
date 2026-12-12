import { database, ensureSchema, onlineRuntime } from "@/server/postgres";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "iad1";
export async function GET() {
  const pool = database();
  try {
    await ensureSchema(pool);
    const owner = await onlineRuntime(pool);
    const config = owner ? (await pool.query("SELECT config FROM cabezones.runtime WHERE singleton=true AND owner=$1", [owner])).rows[0]?.config : null;
    return Response.json({ online: !!owner, wagers: !!owner && config?.wagersEnabled === true,
      cluster: config?.cluster || null, programId: config?.programId || "", eligibilityMode: config?.eligibilityMode || null },
      { status: owner ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  } catch { return Response.json({ online: false, wagers: false }, { status: 503 }); }
  finally { await pool.end(); }
}
