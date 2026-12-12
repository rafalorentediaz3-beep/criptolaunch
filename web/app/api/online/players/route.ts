import { NextRequest, NextResponse } from "next/server";
import { database } from "@/server/postgres";
import { allowedOrigin } from "@/server/gateway";
import { beginPlayerSignIn, completePlayerSignIn, endPlayerSession, PLAYER_COOKIE, PLAYER_SESSION_MS, playerSession } from "@/server/player-auth";
import { changeFriendship, findOnlinePlayers, markPlayerOnline, PlayerActionError, playerDirectory, playerPresence,
  countUnreadPlayerMessages, readConversations, readPlayerMessages, respondToChallenge, savePlayerProfile, sendPlayerChallenge, sendPlayerMessage } from "@/server/players";
import { SOLANA_CHAIN } from "@/lib/solana/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
let pool: ReturnType<typeof database> | undefined;

const reply = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { "Cache-Control": "no-store" } });
function errorResponse(error: unknown) {
  return error instanceof PlayerActionError ? reply({ error: error.message }, error.status) : reply({ error: "Players is temporarily unavailable." }, 503);
}

export async function GET(request: NextRequest) {
  try {
    const db = pool ??= database();
    const { searchParams, origin } = request.nextUrl;
    const wallet = await playerSession(db, request.cookies.get(PLAYER_COOKIE)?.value, searchParams.get("wallet") ?? undefined, origin);
    if (searchParams.has("online")) {
      return reply({ players: await findOnlinePlayers(db, "", Date.now(), 8, wallet) });
    }
    if (searchParams.has("chat")) {
      if (!wallet) return reply({ error: "Sign in with your wallet to open this conversation." }, 401);
      return reply({ messages: await readPlayerMessages(db, wallet, searchParams.get("chat"), searchParams.get("recipientId")) });
    }
    if (searchParams.has("conversations")) {
      if (!wallet) return reply({ error: "Sign in with your wallet to open recent chats." }, 401);
      return reply({ conversations: await readConversations(db, wallet) });
    }
    if (searchParams.has("unread")) {
      if (!wallet) return reply({ error: "Sign in with your wallet to check recent chats." }, 401);
      const cursor = Date.now();
      const since = Number(searchParams.get("since") ?? cursor);
      if (!Number.isSafeInteger(since) || since < 0 || since >= cursor) {
        return reply({ count: 0, invitations: 0, cursor });
      }
      return reply({ ...await countUnreadPlayerMessages(db, wallet, since, cursor), cursor });
    }
    return reply(await playerDirectory(db, { wallet, username: searchParams.get("username") ?? undefined, search: searchParams.get("q") ?? "" }));
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: NextRequest) {
  const { origin } = request.nextUrl;
  if (request.headers.get("origin") !== origin || !allowedOrigin(origin)) return reply({ error: "Invalid origin." }, 403);
  try {
    const raw = await request.text();
    if (raw.length > 22_000) return reply({ error: "Request too large." }, 413);
    const body = JSON.parse(raw);
    if (body?.action === "signOut") {
      await endPlayerSession(pool ??= database(), request.cookies.get(PLAYER_COOKIE)?.value, origin);
      const response = reply({ signedIn: false });
      response.cookies.set(PLAYER_COOKIE, "", { httpOnly: true, secure: origin.startsWith("https:"), sameSite: "strict", path: "/", maxAge: 0 });
      return response;
    }
    if (!body || typeof body.wallet !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.wallet)) {
      return reply({ error: "Connect your Solana wallet first." }, 400);
    }
    const db = pool ??= database();
    if (body.action === "begin") return reply({ input: await beginPlayerSignIn(db, body.wallet, origin, SOLANA_CHAIN) });
    if (body.action === "signIn") {
      const token = await completePlayerSignIn(db, body.wallet, origin, body);
      await markPlayerOnline(db, body.wallet);
      const response = reply({ signedIn: true });
      response.cookies.set(PLAYER_COOKIE, token, { httpOnly: true, secure: origin.startsWith("https:"), sameSite: "strict", path: "/", maxAge: PLAYER_SESSION_MS / 1000 });
      return response;
    }
    const wallet = await playerSession(db, request.cookies.get(PLAYER_COOKIE)?.value, body.wallet, origin);
    if (!wallet) return reply({ error: "Sign in with your wallet to continue." }, 401);
    switch (body.action) {
      case "profile": return reply({ me: await savePlayerProfile(db, wallet, body) });
      case "presence": return reply(await playerPresence(db, wallet));
      case "friend": case "acceptFriend": case "removeFriend":
        await changeFriendship(db, wallet, body.username, body.action); break;
      case "challenge": await sendPlayerChallenge(db, wallet, body.username, body.stake); break;
      case "acceptChallenge": case "declineChallenge":
        await respondToChallenge(db, wallet, body.id, body.action === "acceptChallenge"); break;
      case "message": await sendPlayerMessage(db, wallet, body.username, body.recipientId, body.text); break;
      default: return reply({ error: "Invalid action." }, 400);
    }
    return reply({ saved: true });
  } catch (error) { return error instanceof SyntaxError ? reply({ error: "Invalid request." }, 400) : errorResponse(error); }
}
