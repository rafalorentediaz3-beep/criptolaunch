"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSolanaWallet } from "@/components/SolanaWalletProvider";
import { ESCROW_PROGRAM_ID, SOLANA_CLUSTER, matchServerUrl, type MatchRegion } from "../solana/config";
import type { Controls } from "../soccer";
import type { CustomDesign } from "../custom-team";
import { clubForPlayer } from "../teams";
import { ROOM_CHAT_LIMIT, type ClientMessage, type LobbyRoom, type RoomChatMessage, type RoomView, type ServerConfig, type ServerMessage } from "./protocol";
import { PLATFORM_FEE_BPS, PLATFORM_TREASURY } from "../solana/fees";
import { DECLARATION_VERSION, validOnlineDeclaration, type EligibilityDeclaration } from "./eligibility";

type Operation = Extract<ClientMessage, { requestId: string }>;
type OperationReply = Extract<ServerMessage, {type: "transaction" | "play_stake_offer" | "play_stake_submitted"}>;

export function useOnlineMatch(region: MatchRegion | undefined) {
  const wallet = useSolanaWallet();
  const walletRef = useRef(wallet); walletRef.current = wallet;
  const socketRef = useRef<WebSocket | null>(null);
  const authRequested = useRef(false);
  const authenticatedRef = useRef(false);
  const sequence = useRef(0);
  const latestRoom = useRef<{ room: RoomView; received: number; metadata: string; side: 0 | 1 } | null>(null);
  const readGameSnapshot = useCallback((room: RoomView) => {
    const snapshot = latestRoom.current;
    return snapshot?.room.code === room.code && snapshot.room.round === room.round
      && snapshot.room.phase === room.phase ? { game: snapshot.room.game, received: snapshot.received } : null;
  }, []);
  const operationRef = useRef<{ id: string; resolve: (reply: OperationReply) => void; reject: (error: Error) => void; timeout: ReturnType<typeof setTimeout> } | null>(null);
  const failOperation = useCallback((message: string) => {
    const operation = operationRef.current;
    if (operation) { operationRef.current = null; clearTimeout(operation.timeout); operation.reject(new Error(message)); }
  }, []);
  const [status, setStatus] = useState("offline");
  const [connectionAddress, setConnectionAddress] = useState<string | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [goalTotal, setGoalTotal] = useState<string | null>(null);
  const [eligibility, setEligibility] = useState<EligibilityDeclaration | null>(null);
  const [declaringEligibility, setDeclaringEligibility] = useState(false);
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [room, setRoom] = useState<RoomView | null>(null);
  const [chat, setChat] = useState<{ code: string; messages: RoomChatMessage[] } | null>(null);
  const [side, setSide] = useState<0 | 1>(0);
  const [rooms, setRooms] = useState<LobbyRoom[]>([]);
  const [error, setError] = useState("");
  const [ping, setPing] = useState<number | null>(null);
  const send = useCallback((message: ClientMessage) => {
    if (socketRef.current?.readyState !== WebSocket.OPEN) throw new Error("Not connected to the match server.");
    socketRef.current.send(JSON.stringify(message));
  }, []);
  useEffect(() => {
    if (!region) return;
    latestRoom.current = null;
    setRoom(null); setChat(null); setRooms([]); setAuthenticated(false); setEligibility(null); setDeclaringEligibility(false); authenticatedRef.current = false; setError(""); setConfig(null); sequence.current = 0;
    setGoalTotal(null);
    const address = wallet.account?.address;
    let endpoint: string;
    try { endpoint = matchServerUrl(region); } catch (cause) { setError((cause as Error).message); return; }
    if (!endpoint) { setStatus("unconfigured"); return; }
    const storageKey = `cabezones-session:${endpoint}:${address}`;
    const token = () => { try { return sessionStorage.getItem(storageKey); } catch { return null; } };
    let disposed = false;
    let reconnect: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    let stopReconnecting = false;
    const connect = () => {
      if (disposed || stopReconnecting) return;
      setStatus("connecting"); authRequested.current = false;
      const socket = new WebSocket(endpoint); socketRef.current = socket;
      socket.onopen = () => { if (!disposed) { tries = 0; setConnectionAddress(address || ""); setStatus("connected"); setError(""); } };
      socket.onmessage = (event) => {
        if (disposed || socket !== socketRef.current) return;
        let message: ServerMessage;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === "hello") {
          if (message.config.cluster !== SOLANA_CLUSTER) {
            stopReconnecting = true; setError("The website and match server are using different networks."); socket.close(); return;
          }
          setConfig(message.config);
          const saved = address ? token() : null; if (saved && !authenticatedRef.current) socket.send(JSON.stringify({ type: "resume", address, token: saved }));
        } else if (message.type === "challenge" && authRequested.current) {
          authRequested.current = false;
          void walletRef.current.signIn(message.input).then((output) => {
            if (socket.readyState !== WebSocket.OPEN || walletRef.current.account?.address !== address) return;
            socket.send(JSON.stringify({ type: "authenticate", address, signedMessage: [...output.signedMessage], signature: [...output.signature], format: output.signedMessageFormat }));
          }).catch((cause) => setError(cause instanceof Error ? cause.message : "No se pudo firmar el acceso."));
        } else if (message.type === "authenticated") {
          if (message.address !== address) { stopReconnecting = true; socket.close(); return; }
          try { sessionStorage.setItem(storageKey, message.token); } catch { /* Signing again remains possible. */ }
          setAuthenticated(true); authenticatedRef.current = true; setStatus("authenticated"); setError(""); sequence.current = 0;
          setEligibility(validOnlineDeclaration(message.eligibility) ? message.eligibility : null);
        } else if (message.type === "goal_total") {
          if (address) setGoalTotal(message.goals);
        } else if (message.type === "eligibility") {
          setEligibility(validOnlineDeclaration(message.declaration) ? message.declaration : null); setDeclaringEligibility(false);
        } else if (message.type === "lobby") setRooms(message.rooms);
        else if (message.type === "room") {
          if ((message.side === 0 ? message.room.host : message.room.guest) !== address) return;
          const { game: _game, ...roomMetadata } = message.room;
          const metadata = JSON.stringify(roomMetadata);
          const previous = latestRoom.current;
          latestRoom.current = { room: message.room, received: performance.now(), metadata, side: message.side };
          // The canvas reads every snapshot, while the lobby only renders when its data changes.
          if (!previous || previous.metadata !== metadata || previous.side !== message.side) {
            setRoom(message.room);
            setSide(message.side);
          }
        } else if (message.type === "room_chat") {
          setChat(current => {
            const messages = new Map((current?.code === message.code ? current.messages : []).map(item => [item.id, item]));
            for (const item of message.messages) messages.set(item.id, item);
            return { code: message.code, messages: [...messages.values()].sort((a, b) => a.sentAt - b.sentAt).slice(-ROOM_CHAT_LIMIT) };
          });
        } else if (message.type === "left") { latestRoom.current = null; setRoom(null); setChat(null); }
        else if (message.type === "transaction" || message.type === "play_stake_offer" || message.type === "play_stake_submitted") {
          const operation = operationRef.current;
          const requestId = message.type === "play_stake_submitted" ? message.requestId : message.offer.requestId;
          if (operation && requestId === operation.id) {
            operationRef.current = null; clearTimeout(operation.timeout); operation.resolve(message);
          }
        }
        // `sentAt` is echoed unchanged by the server, so measure it against the
        // same browser's monotonic clock. Date.now() can be offset from the
        // server clock and report a misleading (often zero) round-trip time.
        else if (message.type === "pong") setPing(Math.max(0, performance.now() - message.sentAt));
        else if (message.type === "error") {
          setDeclaringEligibility(false);
          setError(message.message);
          failOperation(message.message);
          if (!authenticatedRef.current) { try { sessionStorage.removeItem(storageKey); } catch { /* No persistent session. */ } }
        }
      };
      socket.onerror = () => { if (!disposed) setError("Could not connect to the match server."); };
      socket.onclose = (event) => {
        if (disposed) return;
        failOperation("The connection closed. Request the operation again.");
        setAuthenticated(false); authenticatedRef.current = false; setStatus("disconnected"); setRooms([]);
        setEligibility(null); setDeclaringEligibility(false);
        if (event.code === 4003) { try { sessionStorage.removeItem(storageKey); } catch { /* Signing in again remains available. */ } }
        if (event.code === 4001) { stopReconnecting = true; setError("This wallet is signed in on another tab. Close that session and reload this page."); }
        if (!stopReconnecting) reconnect = setTimeout(connect, Math.min(8000, 1000 * 2 ** tries++));
      };
    };
    connect();
    const latency = setInterval(() => { if (socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify({ type: "ping", sentAt: performance.now() })); }, 2000);
    return () => {
      disposed = true; if (reconnect) clearTimeout(reconnect); clearInterval(latency);
      failOperation("The wallet or session has changed.");
      if (walletRef.current.account?.address !== address) {
        try { sessionStorage.removeItem(storageKey); } catch { /* No stored session. */ }
        if (socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify({ type: "logout" }));
      }
      socketRef.current?.close(); socketRef.current = null;
    };
  }, [region, wallet.account?.address, failOperation]);

  function authenticate() {
    if (!wallet.account) return;
    if (connectionAddress !== wallet.account.address || status !== "connected") throw new Error("Wait for your wallet to connect to the server.");
    setError(""); authRequested.current = true; send({ type: "challenge", address: wallet.account.address });
  }
  const input = useCallback((controls: Controls) => {
    if (authenticatedRef.current && socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify({ type: "input", sequence: sequence.current++, controls }));
  }, []);
  function requestOperation(build: (id: string) => Operation): Promise<OperationReply> {
    if (operationRef.current) return Promise.reject(new Error("Another operation is being prepared."));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => failOperation("The server took too long. Try again."), 25_000);
      operationRef.current = { id, resolve, reject, timeout };
      try { send(build(id)); }
      catch (cause) { failOperation(cause instanceof Error ? cause.message : "Could not prepare the operation."); }
    });
  }
  const wagersAvailable = !!config?.wagersEnabled && !!ESCROW_PROGRAM_ID && config.programId === ESCROW_PROGRAM_ID
    && config.feeBasisPoints === PLATFORM_FEE_BPS && config.treasury === PLATFORM_TREASURY && config.playerPaysNetwork === true;
  function requireOnlineAge() {
    if (!authenticatedRef.current || !validOnlineDeclaration(eligibility)) throw new Error("Confirm you are 18 or older before creating or joining any online room.");
  }
  function requireDifferentTeam(code: string, team: number) {
    if (rooms.some(item => item.code === code.toUpperCase() && item.team === clubForPlayer(team))) throw new Error("Choose a different team. Both players cannot use the same team.");
  }
  return {
    status, authenticated, canAuthenticate: status === "connected" && !!wallet.account && connectionAddress === wallet.account.address, config, room, side, rooms, error, setError, ping, authenticate, input, readGameSnapshot,
    wagersAvailable, eligibility, declaringEligibility, adultConfirmed: validOnlineDeclaration(eligibility),
    wagersEnabled: wagersAvailable && validOnlineDeclaration(eligibility),
    declareEligibility: (adult: boolean) => {
      if (!authenticatedRef.current) throw new Error("Sign in with your wallet first.");
      setDeclaringEligibility(true); setError("");
      try { send({ type: "eligibility", adult, country: "", version: DECLARATION_VERSION }); }
      catch (cause) { setDeclaringEligibility(false); throw cause; }
    },
    prepareOperation: async (kind: "deposit" | "settlement") => {
      const reply = await requestOperation(requestId => ({ type: kind === "deposit" ? "prepare_deposit" : "prepare_settlement", requestId }));
      if (reply.type !== "transaction") throw new Error("Invalid transaction offer.");
      return reply.offer;
    },
    preparePlayStake: async () => {
      const reply = await requestOperation(requestId => ({ type: "prepare_play_stake", requestId }));
      if (reply.type !== "play_stake_offer") throw new Error("Invalid play balance offer.");
      return reply.offer;
    },
    submitPlayStake: async (offerId: string, signature: string) => {
      const reply = await requestOperation(requestId => ({ type: "submit_play_stake", requestId, offerId, signature }));
      if (reply.type !== "play_stake_submitted") throw new Error("Invalid stake receipt.");
      return reply.signature;
    },
    create: (stake: string, team: number, custom?: CustomDesign, challengeId?: string) => { requireOnlineAge(); latestRoom.current = null; setRoom(null); send({ type: "create", stake, team, custom, challengeId }); },
    join: (code: string, team: number, custom?: CustomDesign) => { requireOnlineAge(); requireDifferentTeam(code, team); latestRoom.current = null; setRoom(null); send({ type: "join", code: code.toUpperCase(), team, custom }); },
    switchRoom: (code: string, team: number, custom?: CustomDesign) => {
      requireOnlineAge();
      requireDifferentTeam(code, team);
      send({ type: "leave" });
      send({ type: "join", code: code.toUpperCase(), team, custom });
    },
    confirmReady: (code: string, revision = 0) => { requireOnlineAge(); send({ type: "ready", code, revision }); },
    chat: chat?.code === room?.code ? chat?.messages : undefined, goalTotal,
    sendChat: (code: string, text: string) => send({ type: "room_message", code, text }),
    proposeStake: (code: string, revision: number, stake: string) => { requireOnlineAge(); send({ type: "propose_stake", code, revision, stake }); },
    leave: () => send({ type: "leave" }), funding: () => send({ type: "funding" }),
    settlementSubmitted: (matchId: string, signature: string) => send({ type: "settlement_submitted", matchId, signature }),
    clearRoom: () => {
      if (room?.rematchOpen && authenticatedRef.current) send({ type: "leave" });
      else { latestRoom.current = null; setRoom(null); setChat(null); }
    },
  };
}
