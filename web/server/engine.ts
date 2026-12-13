import { createHash, randomBytes } from "node:crypto";
import { createMatch, idleControls, resetKickoff, stepMatch, type Controls, type Match } from "../lib/soccer.ts";
import { playerById, TEAMS } from "../lib/teams.ts";
import { CUSTOM_TEAM_ID, customTeam, parseCustomDesign } from "../lib/custom-team.ts";
import { MAX_STAKE_LAMPORTS } from "../lib/solana/amounts.ts";
import { wagerAmounts } from "../lib/solana/fees.ts";
import { ROOM_CHAT_LIMIT, type LobbyRoom, type RoomAction, type RoomChatMessage, type RoomView, type ServerMessage, type TransactionOffer } from "../lib/online/protocol.ts";
import type { MatchChain } from "./chain.ts";
import type { Journal } from "./journal-types.ts";

type ReplayInput = { tick: number; side: number; controls: Controls };
type RecordedStake = Pick<RoomView, "ticket" | "funded"> & {
  createdAt: number; fundedAt?: [number | null, number | null]; winner?: 0 | 1 | null;
};
type Room = RoomView & {
  hostTeam: number; tick: number; inputs: [Controls, Controls]; lastInput: [number, number];
  sequences: [number, number]; initial: Match | null; replay: ReplayInput[];
  createdAt: number; fundedAt?: [number | null, number | null];
  countdownUntil: number; resultHash: string | null; settlementError: boolean;
  closed?: boolean; chat?: RoomChatMessage[]; pastStakes?: RecordedStake[];
  challengeId?: string; challengeGuest?: string;
};
type Peer = { send: (message: ServerMessage, snapshot?: boolean) => void; origin: string };
const GRACE = 30_000;
const ROOM_LIFETIME = 60 * 60_000;
const terminal = (room: Room) => room.phase === "finished" || room.phase === "cancelled";

function pickPlayer(id: number, design: unknown) {
  const player = id === CUSTOM_TEAM_ID
    ? { clubIndex: CUSTOM_TEAM_ID, skin: customTeam(parseCustomDesign(design)) }
    : playerById.get(id);
  if (!player) throw new Error("Invalid team.");
  return player;
}

function roomNetLamports(room: Room): RoomView["roomNetLamports"] {
  if (room.phase !== "finished" || !room.ticket || room.winner === null) return;
  const rounds = [...(room.pastStakes ?? []), room];
  const net = [0n, 0n];
  for (const { winner, ticket } of rounds) {
    // Older rematch records do not contain the outcome.
    if (winner == null || !ticket) return;
    const { grossStake, prize } = wagerAmounts(ticket.stake);
    net[0] -= grossStake;
    net[1] -= grossStake;
    net[winner] += prize;
  }
  return [net[0].toString(), net[1].toString()];
}

export class MatchEngine {
  readonly chain: MatchChain;
  readonly journal: Journal;
  readonly now: () => number;
  onLobby: ((rooms: LobbyRoom[]) => void) | null = null;
  readonly rooms = new Map<string, Room>();
  readonly peers = new Map<string, Peer>();
  readonly busy = new Set<string>();
  private accumulator = 0;
  private previous: number;
  private lastBroadcast = 0;
  private lastSave = 0;
  private lastFunding = 0;
  constructor(chain: MatchChain, journal: Journal, now: () => number = Date.now) {
    this.chain = chain; this.journal = journal; this.now = now; this.previous = now();
    for (const item of journal.load()) {
      const room = item as Room;
      if (!room.code || !room.game || !room.host) continue;
      room.expiresAt = room.createdAt + ROOM_LIFETIME;
      room.ready ??= [false, false];
      room.connected = [false, false]; room.inputs = [idleControls(), idleControls()];
      room.reconnectUntil = [now() + GRACE, room.guest ? now() + GRACE : null];
      this.rooms.set(room.code, room);
    }
  }
  activeRoom(address: string) {
    return [...this.rooms.values()].find((room) => !terminal(room) && (room.host === address || room.guest === address));
  }
  private currentRoom(address: string) {
    const active = this.activeRoom(address);
    if (active) return active;
    let latest: Room | undefined;
    for (const room of this.rooms.values()) {
      if ((room.host === address || room.guest === address) && (!latest || room.createdAt >= latest.createdAt)) latest = room;
    }
    return latest;
  }
  private rematchOpen(room: Room) {
    return room.phase === "finished" && !!room.guest && !room.closed && this.now() < room.expiresAt;
  }
  private roomForAction(address: string, code: string) {
    const room = this.currentRoom(address);
    if (!room?.guest || room.code !== code || room.closed || room.phase === "cancelled" || this.now() >= room.expiresAt
      || this.currentRoom(room.host) !== room || this.currentRoom(room.guest) !== room) throw new Error("This room is no longer open for both players.");
    return room;
  }
  attach(address: string, peer: Peer) {
    this.peers.set(address, peer);
    const room = this.currentRoom(address);
    if (room && (!terminal(room) || !room.closed)) {
      const side = room.host === address ? 0 : 1;
      room.connected[side] = true; room.reconnectUntil[side] = null; room.sequences[side] = -1;
      room.inputs[side] = idleControls();
      this.startReadyRoom(room);
      this.journal.save(room.code, room);
      this.broadcastRoom(room, terminal(room) && !this.rematchOpen(room) ? address : undefined);
      if (!room.closed && room.phase !== "cancelled" && room.chat?.length && this.now() < room.expiresAt) {
        peer.send({ type: "room_chat", code: room.code, messages: room.chat });
      }
    }
    peer.send({ type: "lobby", rooms: this.lobby() });
  }
  detach(address: string, peer: Peer) {
    if (this.peers.get(address) !== peer) return;
    this.peers.delete(address);
    const room = this.currentRoom(address);
    if (!room || (terminal(room) && !this.rematchOpen(room))) return;
    const side = room.host === address ? 0 : 1;
    room.connected[side] = false; room.reconnectUntil[side] = this.now() + GRACE;
    room.inputs[side] = idleControls(); this.journal.save(room.code, room); this.broadcastRoom(room);
  }
  lobby(): LobbyRoom[] {
    return [...this.rooms.values()].filter((room) => room.phase === "waiting" && room.connected[0] && this.now() < room.expiresAt)
      .map((room) => ({ code: room.code, host: room.host, stake: room.stake, team: room.hostTeam, ...(room.challengeId && { challenge: true as const }) }));
  }
  broadcastLobby() { const message: ServerMessage = { type: "lobby", rooms: this.lobby() }; for (const peer of this.peers.values()) peer.send(message); this.onLobby?.(message.rooms); }
  broadcastRoom(room: Room, only?: string, snapshot = false) {
    const { code, phase, host, guest, stake, funded, ready, expiresAt, connected, ticket, countdown, overtime, reconnectUntil, winner, reason, settlementSignature, settlementError, resultHash, game } = room;
    const view: RoomView = { code, phase, host, guest, stake, funded, ready, expiresAt, connected, ticket, countdown, overtime, reconnectUntil, winner, reason, settlementSignature, settlementError, resultHash, game,
      endedAt: room.endedAt, roomNetLamports: roomNetLamports(room),
      round: room.round ?? 1, termsRevision: room.termsRevision ?? 0, rematchOpen: this.rematchOpen(room),
      chatOpen: !!guest && !room.closed && phase !== "cancelled" && this.now() < expiresAt };
    if (!only || only === host) this.peers.get(host)?.send({ type: "room", room: view, side: 0 }, snapshot);
    if (guest && (!only || only === guest)) this.peers.get(guest)?.send({ type: "room", room: view, side: 1 }, snapshot);
  }
  private closeResult(room: Room) {
    room.closed = true;
    room.chat = [];
    this.journal.save(room.code, room);
    for (const player of [room.host, room.guest]) if (player && this.currentRoom(player) === room) this.broadcastRoom(room, player);
  }
  private closePreviousResult(address: string) {
    const previous = this.currentRoom(address);
    if (previous && this.rematchOpen(previous)) this.closeResult(previous);
  }
  private requireMatchSlot() {
    if ([...this.rooms.values()].filter((item) => ["ready", "funding", "countdown", "playing", "settling"].includes(item.phase)).length >= 32) {
      throw new Error("All match slots are occupied. Try again shortly.");
    }
  }
  async requireStake(address: string, stake: string) {
    if (!/^\d{1,16}$/.test(stake) || BigInt(stake) > MAX_STAKE_LAMPORTS) throw new Error("Invalid amount.");
    if (BigInt(stake) > 0n) {
      if (!this.chain.config.wagersEnabled) throw new Error("SOL deposits are not enabled on this server yet.");
      if (!await this.chain.eligible(address, this.peers.get(address)?.origin || "")) throw new Error("Wagers are not enabled for this wallet. You can play for free.");
    }
  }
  async create(address: string, stake: string, team: number, custom?: unknown, challenge?: { id: string; opponent: string }) {
    const previous = challenge && [...this.rooms.values()].find(room => room.challengeId === challenge.id);
    if (previous) {
      if (previous.host === address && this.activeRoom(address) === previous) { this.broadcastRoom(previous, address); return previous; }
      throw new Error("This challenge already had a room. Send a new challenge to play again.");
    }
    if (this.activeRoom(address)) throw new Error("You already have an open game.");
    if (this.rooms.size >= 1000) throw new Error("The server is full.");
    const player = pickPlayer(team, custom);
    await this.requireStake(address, stake);
    if (this.activeRoom(address)) throw new Error("You already have an open game.");
    const code = randomBytes(6).toString("hex").toUpperCase();
    const createdAt = this.now();
    this.closePreviousResult(address);
    const room: Room = {
      code, host: address, guest: null, hostTeam: player.clubIndex, phase: "waiting", stake: BigInt(stake).toString(),
      ready: [false, false], expiresAt: createdAt + ROOM_LIFETIME,
      funded: [false, false], connected: [true, false], ticket: null, countdown: 3, overtime: false,
      reconnectUntil: [null, null], winner: null, reason: null, settlementSignature: null,
      game: createMatch(player.skin, TEAMS[player.clubIndex === CUSTOM_TEAM_ID ? 0 : (player.clubIndex + 1) % TEAMS.length]), tick: 0,
      inputs: [idleControls(), idleControls()], lastInput: [0, 0], sequences: [-1, -1], initial: null,
      replay: [], createdAt, countdownUntil: 0, resultHash: null, settlementError: false,
      ...(challenge && { challengeId: challenge.id, challengeGuest: challenge.opponent }),
    };
    this.rooms.set(code, room); this.journal.save(code, room); this.broadcastRoom(room); this.broadcastLobby(); return room;
  }
  async join(address: string, code: string, team: number, custom?: unknown) {
    if (this.activeRoom(address)) throw new Error("You already have an open game.");
    const player = pickPlayer(team, custom);
    const room = this.rooms.get(code.toUpperCase());
    if (!room || room.phase !== "waiting" || !room.connected[0] || this.now() >= room.expiresAt || room.host === address) throw new Error("This room is no longer available.");
    if (room.challengeGuest && room.challengeGuest !== address) throw new Error("This room is reserved for the player who accepted the challenge.");
    if (room.hostTeam === player.clubIndex) throw new Error("Choose a different team. Both players cannot use the same team.");
    await this.requireStake(address, room.stake);
    if (room.phase !== "waiting" || !room.connected[0] || this.now() >= room.expiresAt || this.activeRoom(address)) throw new Error("This room is no longer available.");
    this.requireMatchSlot();
    this.closePreviousResult(address);
    room.guest = address; room.connected[1] = true; room.phase = "ready";
    room.game = createMatch(room.game.players[0], player.skin);
    this.journal.save(room.code, room); this.broadcastRoom(room); this.broadcastLobby(); return room;
  }
  confirmReady(address: string, code: string, revision = 0) {
    const room = this.activeRoom(address);
    if (!room || room.code !== code || room.phase !== "ready" || this.now() >= room.expiresAt) return;
    if ((room.termsRevision ?? 0) !== revision) throw new Error("The stake changed. Review the new amount before confirming.");
    const side = room.host === address ? 0 : 1;
    if (!room.connected[side] || room.ready[side]) return;
    room.ready[side] = true;
    this.startReadyRoom(room);
    this.journal.save(room.code, room); this.broadcastRoom(room);
  }
  async roomAction(address: string, action: RoomAction) {
    const room = this.roomForAction(address, action.code);
    const side = room.host === address ? 0 : 1;
    if (!room.connected[side]) throw new Error("Reconnect to this room first.");
    if (action.type === "room_message") {
      const chat = room.chat ??= [];
      const sentAt = this.now();
      if (chat.some(message => message.side === side && sentAt - message.sentAt < 1000)) throw new Error("Wait a moment before sending another message.");
      const message: RoomChatMessage = { id: randomBytes(6).toString("hex"), side, text: action.text.trim(), sentAt };
      room.chat = [...chat.slice(1 - ROOM_CHAT_LIMIT), message];
      this.journal.save(room.code, room);
      for (const player of [room.host, room.guest!]) this.peers.get(player)?.send({ type: "room_chat", code: room.code, messages: [message] });
      return;
    }
    const assertProposalAvailable = () => {
      if (this.roomForAction(address, action.code) !== room || (room.phase !== "ready" && !this.rematchOpen(room))
        || this.busy.has(room.code) || (room.termsRevision ?? 0) !== action.revision || !room.connected.every(Boolean)) {
        throw new Error("The game or stake changed. Review the room before proposing again.");
      }
    };
    assertProposalAvailable();
    await Promise.all([this.requireStake(room.host, action.stake), this.requireStake(room.guest!, action.stake)]);
    assertProposalAvailable();
    if (room.phase === "finished") {
      this.requireMatchSlot();
      if (room.ticket && room.funded.some(Boolean)) {
        (room.pastStakes ??= []).push({
          ticket: room.ticket, funded: room.funded, createdAt: room.createdAt, fundedAt: room.fundedAt, winner: room.winner,
        });
      }
      room.round = (room.round ?? 1) + 1;
      room.game = createMatch(...room.game.players);
      room.phase = "ready"; room.ticket = null; room.funded = [false, false]; room.fundedAt = undefined;
      room.tick = 0; room.initial = null; room.replay = []; room.overtime = false;
      room.winner = null; room.reason = null; room.settlementSignature = null; room.resultHash = null; room.settlementError = false;
      room.endedAt = undefined;
    }
    room.stake = BigInt(action.stake).toString(); room.ready = [false, false];
    room.termsRevision = action.revision + 1;
    this.journal.save(room.code, room); this.broadcastRoom(room);
  }
  private startReadyRoom(room: Room) {
    if (room.phase !== "ready" || !room.guest || !room.ready.every(Boolean) || !room.connected.every(Boolean)) return;
    const now = this.now();
    if (now >= room.expiresAt) return;
    if (room.stake !== "0") {
      const deadline = Math.min(now + 240_000, room.expiresAt);
      room.ticket = { code: room.code, matchId: randomBytes(32).toString("hex"), host: room.host, guest: room.guest,
        referee: this.chain.config.referee, programId: this.chain.config.programId, cluster: this.chain.config.cluster,
        stake: room.stake, depositDeadline: Math.floor(deadline / 1000), settleDeadline: Math.floor(now / 1000) + 1700 };
      room.phase = "funding";
    } else this.countdown(room);
  }
  countdown(room: Room) {
    room.phase = "countdown"; room.countdownUntil = this.now() + 3000; room.countdown = 3;
    room.inputs = [idleControls(), idleControls()];
  }
  input(address: string, sequence: number, controls: Controls) {
    const room = this.activeRoom(address); if (!room || room.phase !== "playing") return;
    const side = room.host === address ? 0 : 1;
    if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence <= room.sequences[side]) return;
    room.sequences[side] = sequence; room.lastInput[side] = this.now();
    if (JSON.stringify(room.inputs[side]) !== JSON.stringify(controls)) {
      room.inputs[side] = { ...controls }; room.replay.push({ tick: room.tick, side, controls: { ...controls } });
    }
  }
  leave(address: string) {
    const room = this.currentRoom(address);
    if (!room || terminal(room)) {
      if (room && this.rematchOpen(room)) this.closeResult(room);
      this.peers.get(address)?.send({ type: "left" }); return;
    }
    if (room.phase === "funding") throw new Error("Recover the deposit or wait for it to expire before leaving the room.");
    if (room.phase === "playing" || room.phase === "countdown") {
      room.closed = true;
      room.chat = [];
      this.finish(room, room.host === address ? 1 : 0, "abandon");
    }
    else if (room.phase === "waiting" || room.phase === "ready") this.finish(room, null, "cancelled");
    else if (room.phase === "settling") throw new Error("The game's settlement is still pending.");
  }
  finish(room: Room, winner: 0 | 1 | null, reason: string) {
    if (terminal(room) || room.phase === "settling") return;
    room.winner = winner; room.reason = reason; room.game.phase = "finished";
    room.endedAt = Math.trunc(this.now());
    room.resultHash = createHash("sha256").update(JSON.stringify({ initial: room.initial, inputs: room.replay, score: room.game.score, winner, reason })).digest("hex");
    room.phase = room.ticket ? "settling" : winner === null ? "cancelled" : "finished";
    const record = room.initial && room.guest && winner !== null && (reason === "score" || reason === "golden-goal")
      ? { round: room.round ?? 1, result: { recordKind: "online-goal-result" as const,
        host: room.host, guest: room.guest, score: room.game.score, endedAt: room.endedAt } }
      : undefined;
    this.journal.save(room.code, room, record); this.broadcastRoom(room); this.broadcastLobby();
  }
  async funding(room: Room) {
    if (!room.ticket || room.phase !== "funding" || this.busy.has(room.code)) return;
    this.busy.add(room.code);
    try {
      const account = await this.chain.inspect(room.ticket);
      if (account) {
        const fundedAt = room.fundedAt ??= [null, null];
        const guestFunded = [1, 2, 3].includes(account.state) || (account.state === 4 && account.startedAt > 0);
        if (!room.funded[0]) {
          room.funded[0] = true;
          fundedAt[0] = this.now();
        }
        if (guestFunded && !room.funded[1]) {
          room.funded[1] = true;
          fundedAt[1] = this.now();
        }
      }
      if (account?.state === 4) { room.phase = "cancelled"; room.reason = "refunded"; }
      else if (account && [1, 2].includes(account.state) && room.connected.every(Boolean)) {
        await this.chain.start(room.ticket);
        if (this.now() >= room.expiresAt) this.finish(room, null, "room-expired");
        else this.countdown(room);
      } else if (account && [1, 2].includes(account.state) && room.reconnectUntil.some((deadline) => deadline !== null && this.now() >= deadline)) {
        await this.chain.start(room.ticket); this.finish(room, null, "disconnect-before-start");
      } else if (this.now() / 1000 >= room.ticket.depositDeadline) { room.phase = "cancelled"; room.reason = "funding-expired"; }
      this.journal.save(room.code, room); this.broadcastRoom(room);
    } catch { /* A transient RPC outage never counts as a successful deposit. */ }
    finally { this.busy.delete(room.code); }
  }
  async settle(room: Room) {
    if (!room.ticket || !room.resultHash || room.phase !== "settling" || this.busy.has(room.code)) return;
    this.busy.add(room.code);
    try {
      await this.journal.flush();
      room.settlementSignature = await this.chain.settle(room.ticket, room.winner ?? 2, room.resultHash);
      room.phase = room.winner === null ? "cancelled" : "finished"; room.settlementError = false;
      this.journal.save(room.code, room); this.broadcastRoom(room);
    } catch {
      room.settlementError = true;
      try {
        const account = await this.chain.inspect(room.ticket);
        if (account?.state === 4 || this.now() / 1000 >= room.ticket.settleDeadline) {
          room.phase = "cancelled"; room.winner = null; room.reason = account?.state === 4 ? "refunded" : "recovery-required";
          this.journal.save(room.code, room); this.broadcastRoom(room);
        }
      } catch { /* Recovery from the wallet remains independent of this RPC. */ }
    } finally { this.busy.delete(room.code); }
  }
  async checkFunding(address: string) { const room = this.activeRoom(address); if (room) await this.funding(room); }
  private async playStakeTicket(address: string) {
    const room = this.activeRoom(address);
    const peer = this.peers.get(address);
    if (!room?.ticket || room.phase !== "funding" || !peer || !this.chain.config.playBalance) throw new Error("Play balance betting is unavailable for this match.");
    if (!await this.chain.eligible(address, peer.origin)) throw new Error("Confirm you are 18 or older before staking SOL.");
    if (room.phase !== "funding" || this.now() >= room.expiresAt || this.activeRoom(address) !== room || this.peers.get(address) !== peer) throw new Error("This match is no longer waiting for your stake.");
    return room.ticket;
  }
  async preparePlayStake(address: string, requestId: string) {
    const ticket = await this.playStakeTicket(address);
    if (!this.chain.preparePlayStake) throw new Error("Play balance betting is unavailable.");
    return this.chain.preparePlayStake(ticket, address, requestId);
  }
  async submitPlayStake(address: string, offerId: string, signature: string) {
    const ticket = await this.playStakeTicket(address);
    if (!this.chain.submitPlayStake) throw new Error("Play balance betting is unavailable.");
    return this.chain.submitPlayStake(ticket, address, offerId, signature);
  }
  async prepareWalletOperation(address: string, kind: "deposit" | "settlement", requestId: string): Promise<TransactionOffer> {
    const room = this.activeRoom(address);
    if (!room?.ticket || !this.chain.config.wagersEnabled || !this.peers.has(address)) throw new Error("No escrow is available for this wallet.");
    if (kind === "deposit" && !await this.chain.eligible(address, this.peers.get(address)!.origin)) throw new Error("Confirm you are 18 or older before depositing SOL.");
    if (kind === "deposit" && room.phase === "funding" && this.now() < room.expiresAt && this.chain.prepareDeposit) return this.chain.prepareDeposit(room.ticket, address, requestId);
    if (kind === "settlement" && room.phase === "settling" && room.resultHash && this.chain.prepareSettlement) {
      if (room.winner !== null && address !== (room.winner === 0 ? room.host : room.guest)) throw new Error("Only the winner can confirm this claim.");
      return this.chain.prepareSettlement(room.ticket, address, room.winner ?? 2, room.resultHash, requestId);
    }
    throw new Error("This operation is not available in the game's current state.");
  }
  async recordSettlement(address: string, matchId: string, signature: string) {
    const room = [...this.rooms.values()].find((item) => item.ticket?.matchId === matchId && [item.host, item.guest].includes(address));
    if (!room?.ticket || !room.resultHash || !["settling", "finished", "cancelled"].includes(room.phase) || !this.chain.confirmSettlement) throw new Error("No claim is waiting for confirmation.");
    if (!await this.chain.confirmSettlement(room.ticket, address, room.winner ?? 2, room.resultHash, signature)) throw new Error("Solana has not confirmed that claim for this game yet.");
    if (room.ticket?.matchId !== matchId) return;
    room.settlementSignature = signature; room.settlementError = false;
    room.phase = room.winner === null ? "cancelled" : "finished";
    this.journal.save(room.code, room); this.broadcastRoom(room);
  }
  tick() {
    const now = this.now();
    for (const room of this.rooms.values()) {
      if (terminal(room) && !room.closed && room.guest && now >= room.expiresAt) this.closeResult(room);
      if (terminal(room) || room.phase === "settling" || now < room.expiresAt) continue;
      if (room.phase === "funding") {
        if (this.busy.has(room.code)) continue;
        room.phase = "cancelled"; room.reason = "room-expired";
        this.journal.save(room.code, room); this.broadcastRoom(room);
      } else this.finish(room, null, "room-expired");
    }
    this.accumulator += Math.max(0, Math.min(now - this.previous, 250)) / 1000; this.previous = now;
    while (this.accumulator >= 1 / 120) {
      for (const room of this.rooms.values()) {
        if (room.phase !== "playing") continue;
        for (const side of [0, 1] as const) if (now - room.lastInput[side] > 300 && Object.values(room.inputs[side]).some(Boolean)) {
          room.inputs[side] = idleControls(); room.replay.push({ tick: room.tick, side, controls: idleControls() });
        }
        stepMatch(room.game, room.inputs, 1 / 120, "local"); room.tick++;
        if (room.overtime && room.game.phase === "goal") this.finish(room, room.game.scorer, "golden-goal");
        else if (room.game.phase === "finished") {
          if (room.game.score[0] === room.game.score[1]) {
            if (room.game.goalDelay > 0) resetKickoff(room.game);
            room.overtime = true;
            room.game.phase = "playing";
            room.game.seconds = 1800;
          }
          else this.finish(room, room.game.score[0] > room.game.score[1] ? 0 : 1, "score");
        }
      }
      this.accumulator -= 1 / 120;
    }
    for (const room of this.rooms.values()) {
      let started = false;
      if (room.phase === "countdown") {
        room.countdown = Math.max(0, Math.ceil((room.countdownUntil - now) / 1000));
        if (room.countdown === 0) {
          room.phase = "playing"; room.initial = structuredClone(room.game); this.journal.save(room.code, room);
          this.broadcastRoom(room);
          started = true;
        }
      }
      if (["playing", "countdown"].includes(room.phase)) {
        const expired = room.reconnectUntil.map((deadline) => deadline !== null && now >= deadline);
        if (expired.some(Boolean)) this.finish(room, room.connected.every((value) => !value) ? null : expired[0] ? 1 : 0, "disconnect");
        if (room.ticket && now / 1000 >= room.ticket.settleDeadline - 90) this.finish(room, null, "service-timeout");
      }
      if ((room.phase === "waiting" || room.phase === "ready") && room.reconnectUntil.some(deadline => deadline !== null && now >= deadline)) this.finish(room, null, "disconnect-before-start");
      if (now - this.lastFunding >= 2000) { if (room.phase === "funding") void this.funding(room); if (room.phase === "settling") void this.settle(room); }
      if (!started && now - this.lastBroadcast >= 50 && ["playing", "countdown", "settling"].includes(room.phase)) {
        this.broadcastRoom(room, undefined, room.phase === "playing");
      }
      if (now - this.lastSave >= 1000 && !terminal(room)) this.journal.save(room.code, room);
    }
    if (now - this.lastBroadcast >= 50) this.lastBroadcast = now;
    if (now - this.lastFunding >= 2000) { this.lastFunding = now; this.broadcastLobby(); }
    if (now - this.lastSave >= 1000) this.lastSave = now;
    for (const [code, room] of this.rooms) if (terminal(room) && now - room.createdAt > 86_400_000) this.rooms.delete(code);
  }
  replay(code: string) {
    const room = this.rooms.get(code);
    return room && terminal(room) ? { initial: room.initial, inputs: room.replay, score: room.game.score, winner: room.winner, reason: room.reason, hash: room.resultHash } : null;
  }
}
