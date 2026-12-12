import { upgradeWebSocket } from "@vercel/functions";
import { allowedOrigin, gateway, type GatewaySocket } from "@/server/gateway";

export const runtime = "nodejs";
export const maxDuration = 300;
export const preferredRegion = "iad1";

export async function GET(request: Request) {
  const origin = request.headers.get("origin") || "";
  if (!allowedOrigin(origin)) return new Response("Origin not allowed", { status: 403 });
  try {
    const hub = await gateway();
    return upgradeWebSocket((socket) => { void hub.accept(socket as unknown as GatewaySocket, origin).catch(() => socket.close(1013, "Server unavailable")); });
  } catch {
    return Response.json({ error: "The online server is not available yet." }, { status: 503 });
  }
}
