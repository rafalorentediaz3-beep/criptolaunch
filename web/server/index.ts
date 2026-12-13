import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { WalletAuth } from "./auth.ts";
import { createMatchChain, type MatchChain } from "./chain.ts";
import { MatchEngine } from "./engine.ts";
import { MatchJournal } from "./journal.ts";
import { validControls, validPlayStakeOperation, validRoomAction, type ClientMessage, type ServerMessage } from "../lib/online/protocol.ts";
import { declaration, validOnlineDeclaration, type EligibilityDeclaration } from "../lib/online/eligibility.ts";

export async function startMatchServer(options: { env?: NodeJS.ProcessEnv; chain?: MatchChain; journal?: MatchJournal; recordPublicKey?: string } = {}) {
  const env = options.env || process.env;
  const allowedOrigins = new Set((env.ALLOWED_ORIGINS || "http://localhost:3000,http://127.0.0.1:3000,http://localhost:3107,http://127.0.0.1:3107").split(",").map((origin) => new URL(origin.trim()).origin));
  const auth = new WalletAuth();
  const declarations = new Map<string, EligibilityDeclaration>();
  const activeSockets = new Map<string, { socket: WebSocket; token: string }>();
  const configuredChain = options.chain || await createMatchChain(env);
  const chain: MatchChain = configuredChain.config.eligibilityMode === "declaration" ? {
    ...configuredChain,
    async eligible(address, origin) {
      const connection = activeSockets.get(address);
      if (!connection || connection.socket.readyState !== WebSocket.OPEN || !validOnlineDeclaration(declarations.get(connection.token))) return false;
      try { auth.resume(connection.token, address, origin); return true; }
      catch { return false; }
    },
  } : configuredChain;
  const journal = options.journal || new MatchJournal(env.MATCH_DB_PATH || "data/matches.sqlite");
  const engine = new MatchEngine(chain, journal);
  const observers = new Map<WebSocket, (message: ServerMessage) => void>();
  engine.onLobby = (rooms) => { for (const send of observers.values()) send({ type: "lobby", rooms }); };
  const ips = new Map<string, number>();
  const actions = new Map<string, number[]>();
  let closing = false;
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (request.method === "GET" && request.url === "/health") {
      response.end(JSON.stringify({ ok: true, cluster: chain.config.cluster, wagersEnabled: chain.config.wagersEnabled,
        automaticSettlement: chain.config.automaticSettlement ?? false, recordPublicKey: options.recordPublicKey })); return;
    }
    const replayCode = /^\/matches\/([A-F0-9]{12})\/replay$/.exec(request.url || "")?.[1];
    const replay = replayCode ? engine.replay(replayCode) : null;
    response.statusCode = replay ? 200 : 404;
    response.end(JSON.stringify(replay || { error: "Not found" }));
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16_384, perMessageDeflate: false });
  server.on("upgrade", (request, socket, head) => {
    const origin = request.headers.origin || "";
    const ip = request.socket.remoteAddress || "unknown";
    if (!allowedOrigins.has(origin) || !["/", "/socket"].includes((request.url || "").split("?")[0]) || (ips.get(ip) || 0) >= 30 || wss.clients.size >= 2000) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
  });
  wss.on("connection", (socket, request) => {
    const id = randomBytes(16).toString("hex");
    const origin = request.headers.origin!;
    const ip = request.socket.remoteAddress || "unknown";
    ips.set(ip, (ips.get(ip) || 0) + 1);
    let address = "";
    let sessionToken = "";
    let tokens = 120;
    let refill = Date.now();
    let alive = true;
    let queue = Promise.resolve();
    let lastGoalResult: string | null = null;
    const send = (message: ServerMessage) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 512_000) { socket.close(4008, "Slow connection"); return; }
      socket.send(JSON.stringify(message));
      if (message.type === "room") {
        const { reason, resultHash } = message.room;
        if (resultHash && resultHash !== lastGoalResult && (reason === "score" || reason === "golden-goal")) {
          lastGoalResult = resultHash;
          send({ type: "goal_total", goals: journal.goals(address) });
        }
      }
    };
    const peer = { send, origin };
    const attach = (wallet: string, token: string) => {
      activeSockets.get(wallet)?.socket.close(4001, "Signed in on another tab");
      observers.delete(socket);
      address = wallet; sessionToken = token; activeSockets.set(wallet, { socket, token });
      const saved = declarations.get(token);
      send({ type: "authenticated", address, token, eligibility: validOnlineDeclaration(saved) ? saved : null }); engine.attach(address, peer);
      send({ type: "goal_total", goals: journal.goals(address) });
    };
    send({ type: "hello", config: chain.config });
    observers.set(socket, send);
    send({ type: "lobby", rooms: engine.lobby() });
    socket.on("pong", () => { alive = true; });
    const heartbeat = setInterval(() => { if (!alive) { socket.terminate(); return; } alive = false; socket.ping(); }, 15_000);
    socket.on("message", (raw) => {
      tokens = Math.min(120, tokens + (Date.now() - refill) * 0.08); refill = Date.now();
      if (--tokens < 0) { socket.close(4008, "Too many requests"); return; }
      queue = queue.then(async () => {
        if (socket.readyState !== WebSocket.OPEN) return;
        const value: unknown = JSON.parse(raw.toString());
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid request.");
        const message = value as ClientMessage;
        if (message.type === "challenge" && !address && typeof message.address === "string") {
          send({ type: "challenge", input: auth.challenge(id, message.address, origin, chain.config.cluster === "mainnet-beta" ? "solana:mainnet" : `solana:${chain.config.cluster}`) }); return;
        }
        if (message.type === "authenticate" && !address && typeof message.address === "string" && Array.isArray(message.signedMessage) && Array.isArray(message.signature)) {
          const token = await auth.verify(id, origin, message.address, message.signedMessage, message.signature, message.format);
          attach(message.address, token); return;
        }
        if (message.type === "resume" && !address && typeof message.token === "string" && typeof message.address === "string") {
          auth.resume(message.token, message.address, origin); attach(message.address, message.token); return;
        }
        if (message.type === "ping" && typeof message.sentAt === "number") { send({ type: "pong", sentAt: message.sentAt }); return; }
        if (!address || activeSockets.get(address)?.socket !== socket) throw new Error("Sign in with your wallet to play online.");
        auth.resume(sessionToken, address, origin);
        if (message.type === "eligibility") {
          const saved = declaration(message, auth.sessions.get(sessionToken)!.expires);
          if (saved) declarations.set(sessionToken, saved); else declarations.delete(sessionToken);
          send({ type: "eligibility", declaration: saved }); return;
        }
        if ((message.type === "create" || message.type === "join" || message.type === "ready" || message.type === "propose_stake" || message.type === "prepare_deposit" || validPlayStakeOperation(message)) && !validOnlineDeclaration(declarations.get(sessionToken))) throw new Error("Confirm you are 18 or older before creating or joining any online room.");
        if (message.type === "logout") { auth.revoke(address, origin); socket.close(1000, "Wallet disconnected"); return; }
        if (message.type === "ping" && typeof message.sentAt === "number") { send({ type: "pong", sentAt: message.sentAt }); return; }
        if (message.type === "input" && validControls(message.controls)) { engine.input(address, message.sequence, message.controls); return; }
        if (message.type === "create") {
          if (message.challengeId !== undefined) throw new Error("Challenge rooms are available on the public server.");
          const recent = (actions.get(address) || []).filter((time) => time > Date.now() - 60_000);
          if (recent.length >= 6) throw new Error("Wait a moment before creating another room.");
          recent.push(Date.now()); actions.set(address, recent);
          if (typeof message.stake !== "string") throw new Error("Invalid amount.");
          await engine.create(address, message.stake, message.team, message.custom); return;
        }
        if (message.type === "join" && typeof message.code === "string" && /^[a-f0-9]{12}$/i.test(message.code)) { await engine.join(address, message.code, message.team, message.custom); return; }
        if (message.type === "ready" && typeof message.code === "string" && /^[A-F0-9]{12}$/.test(message.code)) {
          if (message.revision !== undefined && (!Number.isSafeInteger(message.revision) || message.revision < 0)) throw new Error("Invalid stake revision.");
          engine.confirmReady(address, message.code, message.revision); return;
        }
        if (validRoomAction(message)) { await engine.roomAction(address, message); return; }
        if (message.type === "funding") { await engine.checkFunding(address); return; }
        if (validPlayStakeOperation(message)) {
          if (message.type === "prepare_play_stake") send({ type: "play_stake_offer", offer: await engine.preparePlayStake(address, message.requestId) });
          else send({ type: "play_stake_submitted", requestId: message.requestId,
            signature: await engine.submitPlayStake(address, message.offerId, message.signature) });
          return;
        }
        if (message.type === "settlement_submitted" && /^[a-f0-9]{64}$/.test(message.matchId) && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(message.signature)) {
          await engine.recordSettlement(address, message.matchId, message.signature); return;
        }
        if ((message.type === "prepare_deposit" || message.type === "prepare_settlement") && typeof message.requestId === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(message.requestId)) {
          const offer = await engine.prepareWalletOperation(address, message.type === "prepare_deposit" ? "deposit" : "settlement", message.requestId);
          send({ type: "transaction", offer }); return;
        }
        if (message.type === "leave") { engine.leave(address); return; }
        throw new Error("Invalid request.");
      }).catch((error: unknown) => send({ type: "error", message: error instanceof SyntaxError ? "Invalid request." : error instanceof Error ? error.message : "Could not complete the request." }));
    });
    socket.on("error", () => { /* The close handler owns cleanup. */ });
    socket.on("close", () => {
      observers.delete(socket); clearInterval(heartbeat); auth.challenges.delete(id);
      ips.set(ip, Math.max(0, (ips.get(ip) || 1) - 1));
      if (address && activeSockets.get(address)?.socket === socket) {
        activeSockets.delete(address); if (!closing) engine.detach(address, peer);
      }
    });
  });
  const ticker = setInterval(() => engine.tick(), 1000 / 120);
  const pruning = setInterval(() => { auth.prune(); for (const token of declarations.keys()) if (!auth.sessions.has(token)) declarations.delete(token); journal.prune(Date.now() - 30 * 86_400_000); for (const [address, times] of actions) if (times.every((time) => time < Date.now() - 60_000)) actions.delete(address); }, 60_000);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(env.PORT || 8787), env.HOST || "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  return {
    server, engine, auth,
    async close() {
      closing = true; clearInterval(ticker); clearInterval(pruning);
      for (const room of engine.rooms.values()) journal.save(room.code, room);
      for (const socket of wss.clients) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      wss.close(); journal.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await startMatchServer();
  console.log(`Servidor de partidas preparado en el puerto ${process.env.PORT || 8787}. Apuestas ${app.engine.chain.config.wagersEnabled ? "habilitadas" : "desactivadas"}.`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { void app.close().then(() => process.exit()); });
}
