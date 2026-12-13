"use client";

import { useEffect, useRef, useState } from "react";
import { Buffer } from "buffer";
import { rpcConnection } from "@/lib/solana/rpc";
import { useOnlineMatch } from "@/lib/online/useOnlineMatch";
import { PLAYERS_API, playersRequest } from "@/lib/online/players-client";
import type { PlayerDirectory } from "@/lib/online/players";
import { parseSol, formatSol, formatSolDisplay } from "@/lib/solana/amounts";
import { ESCROW_PROGRAM_ID, EUROPE_MATCH_AVAILABLE, PLAY_BALANCE_ENABLED, SOLANA_CLUSTER, SOLANA_RPC_URL, explorerUrl, matchRegion, type MatchRegion } from "@/lib/solana/config";
import { escrowAddress, readEscrow } from "@/lib/solana/escrow";
import { useSolanaWallet } from "./SolanaWalletProvider";
import { SolanaWalletButton } from "./SolanaWalletButton";
import { DepositRecovery, rememberTicket } from "./DepositRecovery";
import { OnlinePitch } from "./OnlinePitch";
import { wagerAmounts, PLATFORM_TREASURY, TREASURY_RESERVE_OPERATOR, treasuryReserveShortfall } from "@/lib/solana/fees";
import { PublicRooms } from "./PublicRooms";
import { WagerDeclaration } from "./WagerDeclaration";
import { RoomChat } from "./RoomChat";
import { RoomStakeProposal } from "./RoomStakeProposal";
import { MatchResultReceipt } from "./MatchResultReceipt";
import { clubForPlayer } from "@/lib/teams";
import { REGULATION_SECONDS } from "@/lib/soccer";
import type { CustomDesign } from "@/lib/custom-team";
import { browserPlayKey } from "@/lib/solana/play-key";
import { verifyPlayStakeOffer } from "@/lib/solana/play-balance";
import { quoteDirectStake } from "@/lib/solana/transactions";
import { confirmDeploymentSignature } from "@/lib/solana/transport.mjs";

function RoomTimeLeft({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return <p className="room-time">Room closes in <strong>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</strong></p>;
}

export function OnlineLobby({ team, custom, ballColor, onWagerActive }: { team: number; custom?: CustomDesign; ballColor?: string; onWagerActive?: (active: boolean) => void }) {
  const [region, setRegion] = useState<MatchRegion>();
  const online = useOnlineMatch(region);
  const clubIndex = clubForPlayer(team);
  const wallet = useSolanaWallet();
  const { refreshDeposits } = wallet;
  const [amount, setAmount] = useState("0.01");
  const [withStake, setWithStake] = useState(true);
  const [code, setCode] = useState("");
  const [challengeId, setChallengeId] = useState<string>();
  const [challengeGuest, setChallengeGuest] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [signature, setSignature] = useState("");
  const [browserDelegate, setBrowserDelegate] = useState<{ scope: string; address: string } | null>(null);
  const [playKeyFailed, setPlayKeyFailed] = useState(false);
  const room = online.room;
  const matchId = room?.ticket?.matchId;
  const playConfig = PLAY_BALANCE_ENABLED ? online.config?.playBalance : undefined;
  const owner = wallet.account?.address;
  const canRestoreTreasury = SOLANA_CLUSTER === "mainnet-beta" && owner === TREASURY_RESERVE_OPERATOR;
  const [treasuryReserve, setTreasuryReserve] = useState<number | null>(null);
  const fundingMatch = room?.phase === "funding";
  useEffect(() => {
    if (SOLANA_CLUSTER !== "mainnet-beta" || !canRestoreTreasury && !fundingMatch) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const rpc = await rpcConnection(SOLANA_CLUSTER, SOLANA_RPC_URL);
        const shortfall = await treasuryReserveShortfall(rpc);
        if (active) setTreasuryReserve(shortfall);
      } catch { if (active) setTreasuryReserve(null); }
      finally { if (active) timer = setTimeout(refresh, 15000); }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [canRestoreTreasury, fundingMatch]);

  async function restoreTreasury() {
    if (!canRestoreTreasury || !treasuryReserve || busy || wallet.busy) return;
    setBusy(true); setNotice(""); online.setError("");
    try {
      await wallet.restoreTreasuryReserve(treasuryReserve);
      setTreasuryReserve(0);
      setNotice("Fee wallet reserve confirmed. SOL stakes can now be funded.");
    } catch (cause) {
      online.setError(cause instanceof Error ? cause.message : "Could not restore the fee wallet reserve.");
    } finally { setBusy(false); }
  }
  const playScope = `${SOLANA_CLUSTER}:${ESCROW_PROGRAM_ID}:${owner}`;
  const matchedBrowser = browserDelegate?.scope === playScope && browserDelegate.address === wallet.playBalance?.delegate
    && wallet.playBalance?.referee === online.config?.referee;
  const currentMatch = useRef({ owner, matchId });
  currentMatch.current = { owner, matchId };
  const autoPayout = !!online.config?.automaticSettlement && !room?.settlementError;
  const terminal = room?.phase === "finished" || room?.phase === "cancelled";
  const showRoomForm = !room || terminal && !room.rematchOpen;
  const activeWager = !!room && room.stake !== "0" && ["funding", "countdown", "playing", "settling"].includes(room.phase);
  useEffect(() => {
    if (!playConfig || !owner || room?.phase !== "funding") return;
    let active = true;
    setPlayKeyFailed(false);
    void browserPlayKey(playScope).then(entry => {
      if (active && entry) setBrowserDelegate({ scope: playScope, address: entry.address });
    }).catch(() => { if (active) setPlayKeyFailed(true); });
    return () => { active = false; };
  }, [!!playConfig, owner, room?.phase, playScope]);
  useEffect(() => {
    onWagerActive?.(activeWager);
    if (!activeWager) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [activeWager, onWagerActive]);
  useEffect(() => {
    const search = window.location.search;
    const params = new URLSearchParams(search);
    setRegion(matchRegion(search));
    setCode((params.get("room") || params.get("sala"))?.toUpperCase() || "");
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requested = params.get("stake");
    setChallengeId(params.get("challenge") ?? undefined);
    setChallengeGuest(params.has("challenge") && params.get("guest") === "1");
    if (requested === null) return;
    try {
      const stake = parseSol(requested);
      if (stake > 0n) { setAmount(formatSol(stake)); setWithStake(true); }
    } catch { /* A link cannot create a room or submit a deposit. */ }
  }, []);
  useEffect(() => {
    if (!challengeGuest || !challengeId || !owner || room) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ wallet: owner });
    let timer: number;
    async function findRoom() {
      try {
        const { challenges } = await playersRequest<PlayerDirectory>(`${PLAYERS_API}?${query}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const invitation = challenges.find(item => item.id === challengeId && item.state === "accepted" && !item.outgoing);
        if (invitation?.room) { setCode(invitation.room); return; }
      } catch { /* Retry while waiting for the host. */ }
      if (!controller.signal.aborted) timer = window.setTimeout(findRoom, 3000);
    }
    void findRoom();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [challengeGuest, challengeId, owner, room]);
  useEffect(() => {
    const ticket = room?.ticket;
    if (ticket && ticket.programId === ESCROW_PROGRAM_ID && ticket.cluster === SOLANA_CLUSTER) rememberTicket(ticket);
  }, [room?.ticket?.matchId]);
  const depositMatchId = room?.ticket?.matchId;
  const depositConfirmed = room?.funded[online.side];
  const matchPhase = room?.phase;
  useEffect(() => { setSignature(""); setNotice(""); }, [room?.round]);
  useEffect(() => {
    if (depositMatchId && (depositConfirmed || matchPhase === "finished" || matchPhase === "cancelled")) refreshDeposits();
  }, [depositMatchId, depositConfirmed, matchPhase, refreshDeposits]);
  function act(action: () => void) { setNotice(""); online.setError(""); try { action(); } catch (cause) { online.setError(cause instanceof Error ? cause.message : "Could not complete the action."); } }
  function proposeStake(value: string) {
    if (!room) return;
    act(() => online.proposeStake(room.code, room.termsRevision ?? 0, parseSol(value).toString()));
  }
  async function enablePlayBalance() {
    if (!owner || !playConfig || !online.config?.referee || !wallet.playBalance || busy) return;
    setBusy(true); setNotice(""); online.setError("");
    try {
      const entry = await browserPlayKey(playScope, true);
      if (!entry || currentMatch.current.owner !== owner) throw new Error("The wallet changed before authorizing play.");
      await wallet.changePlayBalance({ type: "authorize", delegate: entry.address, referee: online.config.referee });
      setBrowserDelegate({ scope: playScope, address: entry.address });
      setNotice("Play balance is authorized on this browser. Choose Pay from play balance to stake.");
    } catch (cause) { online.setError(cause instanceof Error ? cause.message : "Could not enable play balance betting."); }
    finally { setBusy(false); }
  }
  async function deposit(source: "wallet" | "balance") {
    const ticket = room?.ticket;
    if (!ticket || !wallet.account || busy) return;
    setBusy(true); setSignature(""); online.setError("");
    try {
      if (!online.wagersEnabled || ticket.programId !== ESCROW_PROGRAM_ID || ticket.cluster !== SOLANA_CLUSTER
        || ticket.referee !== online.config?.referee || ticket.stake !== room.stake || ticket.host !== room.host || ticket.guest !== room.guest) throw new Error("The deposit terms do not match this game.");
      if (Date.now() / 1000 >= ticket.depositDeadline) throw new Error("The deposit deadline has passed.");
      const rpc = await rpcConnection(SOLANA_CLUSTER, SOLANA_RPC_URL);
      const state = await readEscrow(rpc, ticket);
      const isHost = wallet.account.address === ticket.host;
      if (!isHost && wallet.account.address !== ticket.guest) throw new Error("This wallet is not a player in this game.");
      if (state?.state === 2 || isHost && state?.state === 0) { online.funding(); setNotice("Your deposit is confirmed. Waiting for the other player."); return; }
      if (state && state.state >= 3) throw new Error("This escrow has already been settled.");
      if (!isHost && !state) throw new Error("Wait for the host to confirm their stake.");
      const commission = wagerAmounts(ticket.stake).commission;
      if (SOLANA_CLUSTER === "mainnet-beta" && commission > 0n) {
        const shortfall = await treasuryReserveShortfall(rpc);
        setTreasuryReserve(shortfall);
        if (commission < BigInt(shortfall)) throw new Error("This stake is on hold until Football Heads restores the fee wallet reserve. No SOL was sent.");
      }
      rememberTicket(ticket);
      let tx: string;
      if (source === "balance") {
        if (!playConfig || !matchedBrowser) throw new Error("Enable play balance betting in this browser first.");
        const entry = await browserPlayKey(playScope);
        if (!entry || entry.address !== wallet.playBalance?.delegate) throw new Error("The play balance key for this browser is unavailable.");
        const offer = await online.preparePlayStake();
        const message = verifyPlayStakeOffer(offer, ticket, wallet.account.address, entry.address, playConfig.feePayer);
        const fee = (await rpc.getFeeForMessage(message, "confirmed")).value;
        if (fee === null || fee !== offer.networkFeeLamports) throw new Error("The network fee is unavailable or changed.");
        const signature = await crypto.subtle.sign("Ed25519", entry.privateKey, Uint8Array.from(message.serialize()));
        if (currentMatch.current.matchId !== ticket.matchId || currentMatch.current.owner !== wallet.account.address) throw new Error("The match or wallet changed.");
        tx = await online.submitPlayStake(offer.requestId, Buffer.from(signature).toString("base64"));
        setSignature(tx); setNotice("Stake submitted. Waiting for Solana confirmation…");
        const receipt = await confirmDeploymentSignature(rpc, tx, "finalized");
        if (receipt.value.err) throw new Error("Solana did not confirm this stake.");
        refreshDeposits();
      } else {
        const action = state?.state === 1 ? "start" : isHost ? "create" : "fund-start";
        const quote = await quoteDirectStake(rpc, ticket, wallet.account.address, action);
        if (quote.balance < quote.required) {
          const option = hasPlayStake && action !== "start"
            ? matchedBrowser ? " Select Pay from play balance." : " Select Enable play balance betting first."
            : "";
          const costs = action === "create" ? " including the match reserve and network fee" : " including the network fee";
          throw new Error(`Your connected wallet has ${formatSol(quote.balance)} SOL. This wallet payment requires ${formatSol(quote.required)} SOL${costs}.${option}`);
        }
        tx = await wallet.sendPreparedTransaction(await online.prepareOperation("deposit"), ticket);
      }
      setSignature(tx); setNotice("Stake confirmed on Solana. Checking both deposits…"); online.funding();
    } catch (cause) { online.setError(cause instanceof Error ? cause.message : "Could not confirm the stake. Check the escrow before trying again."); }
    finally { setBusy(false); }
  }
  async function share() {
    if (!room) return;
    const url = new URL(window.location.origin); url.searchParams.set("room", room.code);
    if (region === "eu") url.searchParams.set("region", "eu");
    try { await navigator.clipboard.writeText(url.toString()); setNotice("Invite link copied."); }
    catch { setNotice(`Share code ${room.code} with your opponent.`); }
  }
  async function claim() {
    if (!room?.ticket || !room.resultHash || busy || !wallet.account) return;
    setBusy(true); online.setError(""); setSignature("");
    try {
      const offer = await online.prepareOperation("settlement");
      const tx = await wallet.sendPreparedTransaction(offer, room.ticket, { outcome: room.winner ?? 2, hash: room.resultHash });
      setSignature(tx); setNotice(room.winner === null ? "Refund confirmed on Solana." : "Prize confirmed on Solana.");
      try { online.settlementSubmitted(room.ticket.matchId, tx); } catch { /* The chain receipt remains valid if the socket reconnects. */ }
    } catch (cause) { online.setError(cause instanceof Error ? cause.message : "Could not confirm the claim."); }
    finally { setBusy(false); }
  }
  function join(code: string) {
    act(() => room?.phase === "waiting" ? online.switchRoom(code, team, custom) : online.join(code, team, custom));
  }
  function joinPublic(item: import("@/lib/online/protocol").LobbyRoom) {
    setCode(item.code);
    if (!online.authenticated) { setNotice("Room selected. Connect your wallet and sign in to join."); document.getElementById("online-access")?.scrollIntoView({ behavior: "smooth", block: "nearest" }); return; }
    if (!online.adultConfirmed || online.declaringEligibility) {
      document.getElementById("online-age")?.focus();
      return;
    }
    if (item.team === clubIndex) {
      setNotice("Choose a different team, then select Join room.");
      document.querySelector<HTMLButtonElement>("#play .team-pick-trigger")?.click();
      return;
    }
    if (item.stake !== "0" && !online.wagersEnabled) { setNotice("SOL rooms are currently unavailable."); return; }
    join(item.code);
  }
  const connected = ["connected", "authenticated"].includes(online.status);
  const selected = online.rooms.find((item) => item.code === code);
  const sameTeamSelected = selected?.team === clubIndex;
  let previewStake = 0n;
  try { previewStake = parseSol(amount); } catch { /* Keep partial input editable. */ }
  const isFunded = !!room?.funded[online.side];
  const awaitingHost = online.side === 1 && !room?.funded[0];
  const canFund = !!room && !busy && !wallet.busy && online.wagersEnabled && !awaitingHost && (!isFunded || room.funded.every(Boolean));
  const playLamports = wallet.playBalance?.lamports ?? 0n;
  const hasPlayStake = !!room && !!playConfig && playLamports >= BigInt(room.stake) + BigInt(online.side === 0 ? playConfig.hostReserveLamports : 0);
  const commission = fundingMatch ? wagerAmounts(room.stake).commission : 0n;
  const waitingForReserve = treasuryReserve !== null && commission > 0n && commission < BigInt(treasuryReserve);
  return <div className="online-layout">
    <div className="online-main">
      {canRestoreTreasury && treasuryReserve !== null && treasuryReserve > 0 && <section className="arena-notice" aria-label="Fee wallet reserve">
        <p>Restore the Football Heads fee wallet with {formatSol(BigInt(treasuryReserve))} SOL to reopen small stakes. Your wallet shows the separate network fee.</p>
        <button type="button" className="arena-button" disabled={busy || wallet.busy} onClick={() => { void restoreTreasury(); }}>Restore fee wallet reserve</button>
      </section>}
      {room?.phase === "waiting" && <section className="waiting-strip"><div><p className="arena-eyebrow">Your room is open</p><h2>Waiting for an opponent <strong className="font-mono">{room.code}</strong></h2><p>{room.stake === "0" ? "Free game." : `${formatSolDisplay(room.stake)} SOL per player. Your opponent will match this amount.`}</p></div><div className="waiting-actions"><button type="button" className="arena-button secondary" onClick={() => { void share(); }}>Copy invite</button><button type="button" className="text-action" onClick={() => act(online.leave)}>Close this room</button></div></section>}
      {(!room || room.phase === "waiting") && <PublicRooms rooms={online.rooms} connected={connected} ownCode={room?.code} onJoin={joinPublic} />}
      {room?.phase === "ready" && <section className="funding-panel">
        <p className="arena-eyebrow">Room {room.code} · Game {room.round ?? 1}</p>
        <h2>Ready to play?</h2>
        <p className="funding-note">{room.stake === "0" ? "Free game. The game starts when both players are ready." : `Stake per player: ${formatSol(room.stake)} SOL. The game starts once both stakes are confirmed.`}</p>
        {room.chatOpen && <RoomStakeProposal key={room.termsRevision ?? 0} stake={room.stake}
          enabled={online.authenticated && online.adultConfirmed && !online.declaringEligibility && room.connected.every(Boolean)} onPropose={proposeStake} />}
        <div className="funding-players">{([0, 1] as const).map(index => <div key={index}>
          <span>{index === online.side ? "You" : "Opponent"}</span>
          <strong>{!room.connected[index] ? "Reconnecting" : room.ready[index] ? "Ready" : "Waiting"}</strong>
        </div>)}</div>
        <div className="waiting-actions">
          <button type="button" className="arena-button" disabled={room.ready[online.side] || !online.adultConfirmed || online.declaringEligibility || room.stake !== "0" && !online.wagersEnabled}
            onClick={() => act(() => online.confirmReady(room.code, room.termsRevision ?? 0))}>{room.ready[online.side] ? "You're ready" : "I'm ready"}</button>
          <button type="button" className="text-action" onClick={() => act(online.leave)}>Leave room</button>
        </div>
      </section>}
      {room?.phase === "funding" && <section className="funding-panel">
        <p className="arena-eyebrow">Room {room.code}</p><h2>Confirm your stake</h2>
        <div className="funding-players">{([0, 1] as const).map(index => <div key={index}><span>{index === online.side ? "You" : "Opponent"}</span><strong>{formatSolDisplay(room.stake)} SOL</strong><p>{room.funded[index] ? "Deposit confirmed" : "Awaiting deposit"}</p></div>)}</div>
        <p className="prize-total">Winner&apos;s prize <strong>{formatSolDisplay(wagerAmounts(room.stake).prize)} SOL</strong></p>
        <p className="funding-note">The 4% platform fee is collected from each stake. Each player covers their network fee. The host also funds the recoverable match reserve.</p>
        {waitingForReserve && <p role="status" className="arena-notice">This stake is on hold until Football Heads restores the fee wallet reserve.</p>}
        <div className="play-funding-actions">
          {playConfig && !isFunded && <>
            <p className="funding-note">Play balance {wallet.playBalance === undefined ? "unavailable" : `${formatSolDisplay(playLamports)} SOL`}</p>
            {matchedBrowser ? <button type="button" className="arena-button full" title={`${room.stake} lamports`} disabled={!canFund || !hasPlayStake} onClick={() => { void deposit("balance"); }}>Pay {formatSolDisplay(room.stake)} SOL from play balance</button>
              : hasPlayStake && !playKeyFailed && <><p className="funding-note">Your play balance covers the stake and any match reserve. Authorize this browser once, then select Pay from play balance.</p><button type="button" className="arena-button full" disabled={!canFund} onClick={() => { void enablePlayBalance(); }}>Enable play balance betting</button></>}
            {!hasPlayStake && wallet.playBalance !== undefined && <p className="funding-note">Add enough SOL to cover the stake, network fee and any match reserve.</p>}
          </>}
          <button type="button" className={`arena-button full${playConfig ? " secondary" : ""}`} disabled={!canFund} onClick={() => { void deposit("wallet"); }}>
            {wallet.busy ? "Confirm in your wallet…" : busy ? "Checking Solana…" : room.funded.every(Boolean) ? "Confirm start" : isFunded ? "Waiting for opponent" : awaitingHost ? "The host deposits first" : `Deposit ${formatSolDisplay(room.stake)} SOL for this match`}
          </button>
        </div>
        <div className="contract-links"><a href={explorerUrl(PLATFORM_TREASURY, "address")} target="_blank" rel="noopener noreferrer">4% fee recipient</a>{room.ticket && <a href={explorerUrl(escrowAddress(room.ticket).toBase58(), "address")} target="_blank" rel="noopener noreferrer">View escrow on Solana</a>}</div>
      </section>}
      {room?.phase === "settling" && <section className="result-panel">
        {room.winner !== null ? <MatchResultReceipt room={room} side={online.side} /> : <h2>Refund pending</h2>}
        <p>{autoPayout ? "Confirming the payment to the eligible wallet on Solana." : room.winner === null ? "Net deposits are refunded. The 4% fee already collected is not refunded." : room.winner === online.side ? "Sign the claim in your wallet. You pay the network fee." : "Waiting for the winner to sign the claim."}</p>
        {!autoPayout && (room.winner === null || room.winner === online.side) && <button type="button" className="arena-button" disabled={busy || wallet.busy} onClick={() => { void claim(); }}>{busy || wallet.busy ? "Confirm in your wallet…" : room.winner === null ? "Confirm refund" : `Claim ${formatSolDisplay(wagerAmounts(room.stake).prize)} SOL`}</button>}
      </section>}
      {room && terminal && <section className="result-panel">
        {room.phase === "finished" ? <MatchResultReceipt room={room} side={online.side} /> : <>
          <h2>Game cancelled</h2>
          <p>{room.reason === "room-expired" && "The one-hour room limit has expired. "}{room.stake !== "0" && "Check My deposits for your net refund. The 4% fee is not refunded."}</p>
          {room.settlementSignature && <a href={explorerUrl(room.settlementSignature)} target="_blank" rel="noopener noreferrer">View confirmed refund</a>}
        </>}
        {room.rematchOpen && <RoomStakeProposal key={room.round ?? 1} stake={room.stake} rematch
          enabled={online.authenticated && online.adultConfirmed && !online.declaringEligibility && room.connected.every(Boolean)} onPropose={proposeStake} />}
        <button type="button" className="arena-button" onClick={() => act(online.clearRoom)}>Back to rooms</button>
      </section>}
      {room && ["countdown", "playing", "settling", "finished"].includes(room.phase) && <div className="match-stage">
        {["countdown", "playing"].includes(room.phase) && room.reconnectUntil.some(deadline => deadline !== null) && <p role="status" className="arena-notice">A player disconnected. They have 30 seconds to return before forfeiting.</p>}
        <OnlinePitch ballColor={ballColor} room={room} side={online.side} connected={online.authenticated} onInput={online.input} ping={online.ping} readGameSnapshot={online.readGameSnapshot} />
        {room.overtime && room.phase === "playing" && <p className="arena-notice">Golden goal: the next goal wins.</p>}
      </div>}
      {room && ["playing", "countdown"].includes(room.phase) && <button type="button" className="text-action leave-match" onClick={() => setConfirmLeave(true)}>Leave game</button>}
      {confirmLeave && <section role="dialog" aria-modal="true" aria-label="Confirm forfeit" className="result-panel"><h2>Leave the game?</h2><p>Your opponent will win{room?.stake !== "0" ? " and receive the prize" : ""}.</p><div className="waiting-actions"><button type="button" className="arena-button" onClick={() => setConfirmLeave(false)}>Keep playing</button><button type="button" className="arena-button secondary" onClick={() => { setConfirmLeave(false); act(online.leave); }}>Confirm forfeit</button></div></section>}
    </div>
    <aside className="online-sidebar" id="online-access">
      {room?.chatOpen && online.authenticated && <RoomChat key={room.code} messages={online.chat} side={online.side}
        onSend={message => act(() => online.sendChat(room.code, message))} />}
      <div className="entry-panel"><div className="entry-heading"><h2>{showRoomForm ? challengeGuest ? "Join challenge" : "Create a game" : "Your room"}</h2><span>{REGULATION_SECONDS} s</span></div>
      {EUROPE_MATCH_AVAILABLE && region && <p className="entry-hint">Match server <strong>{region === "eu" ? "Europe · Frankfurt" : "US East · Virginia"}</strong>
        {showRoomForm && !challengeId && <> · <a className="text-action" href={region === "eu" ? "/#play" : "/?region=eu#play"}>{region === "eu" ? "Switch to US East" : "Switch to Europe"}</a></>}
      </p>}
      {region === "eu" && showRoomForm && withStake && <p className="entry-hint">Claim prizes in your wallet. Europe matches have separate standings and do not count toward weekly rewards.</p>}
      {online.authenticated && online.goalTotal !== null && <p className="entry-hint">Your online goals <strong>{online.goalTotal}</strong></p>}
      {room && (!terminal || room.rematchOpen) && room.phase !== "settling" && Number.isFinite(room.expiresAt) && <RoomTimeLeft expiresAt={room.expiresAt} />}
      {showRoomForm && challengeId && <p className="entry-hint">Accepted challenge · <strong>{formatSolDisplay(previewStake)} SOL</strong> per player</p>}
      {showRoomForm && challengeGuest && !code && <p role="status">Waiting for the challenger to open the room.</p>}
      {showRoomForm && !challengeId && <div className="room-terms">
        <div className="room-type" role="group" aria-label="Room type"><button type="button" aria-pressed={withStake} onClick={() => setWithStake(true)}>SOL match</button><button type="button" aria-pressed={!withStake} onClick={() => setWithStake(false)}>Free match</button></div>
        {withStake ? <><label className="arena-field">SOL per player<input aria-label="SOL per player" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value.replace(",", "."))} /></label><div className="stake-presets">{["0.01", "0.05", "0.10"].map(value => <button type="button" key={value} onClick={() => setAmount(value)}>{value} SOL</button>)}</div>{previewStake > 0n && <p className="stake-preview">Each player: <strong>{formatSolDisplay(previewStake)} SOL</strong><br />Winner's prize: <strong>{formatSolDisplay(wagerAmounts(previewStake).prize)} SOL</strong> after the 4% deposit fee.</p>}<p className="entry-hint">Your stake is public. Your opponent must match it. Creating a room does not transfer SOL.</p></> : <p className="entry-hint">Free game. No SOL deposit or prize.</p>}
      </div>}
      {!wallet.account ? <><p>Connect your wallet to play. Rooms are public and visible without connecting.</p><SolanaWalletButton /></> : !online.authenticated ? <><p>Sign a login message. It does not transfer SOL or approve wagers.</p><button type="button" className="arena-button full" onClick={() => act(online.authenticate)} disabled={wallet.busy || !online.canAuthenticate}>{wallet.busy ? "Check your wallet…" : online.canAuthenticate ? "Sign in" : "Connecting…"}</button></> : <>
        {showRoomForm && !challengeGuest && <button type="button" className="arena-button full" disabled={!online.adultConfirmed || online.declaringEligibility || withStake && (!online.wagersEnabled || previewStake <= 0n)} onClick={() => act(() => { if (withStake && !online.wagersEnabled) throw new Error("Complete the declaration before wagering."); const stake = withStake ? parseSol(amount) : 0n; if (withStake && stake === 0n) throw new Error("The stake must be greater than zero."); online.create(stake.toString(), team, custom, challengeId); })}>{challengeId ? "Open challenge room" : withStake ? "Create SOL room" : "Create free room"}</button>}
        {room?.phase === "waiting" && <p className="entry-hint">To choose a different stake, close this waiting room and create a new one.</p>}
        <WagerDeclaration adult={online.adultConfirmed} pending={online.declaringEligibility} onChange={(adult) => act(() => online.declareEligibility(adult))} />
        {(!challengeGuest || code) && (showRoomForm || room?.phase === "waiting") && <details className="join-by-code" open={!!code}><summary>{code ? "Selected room" : "I have a room code"}</summary><label className="arena-field">Room code<input aria-label="Room code" value={code} maxLength={12} onChange={(event) => setCode(event.target.value.toUpperCase().replace(/[^A-F0-9]/g, ""))} placeholder="12 characters" /></label>{selected && <p>{selected.stake === "0" ? "Free game" : `${formatSolDisplay(selected.stake)} SOL per player`}</p>}{sameTeamSelected && <p role="status">Choose a different team above to join this room.</p>}<button type="button" className="arena-button secondary full" disabled={!online.adultConfirmed || online.declaringEligibility || code.length !== 12 || sameTeamSelected || !!selected && selected.stake !== "0" && !online.wagersEnabled} onClick={() => join(code)}>Join room</button></details>}
      </>}
      </div>
      <div className="match-facts"><p><span>Mode</span><strong>1 vs 1</strong></p><p><span>Draw</span><strong>Golden goal</strong></p><p><span>Network</span><strong>{SOLANA_CLUSTER === "mainnet-beta" ? "Solana" : "Solana test network"}</strong></p></div><p className="fee-note">For wagers, 4% is collected on deposit and is not refunded on cancellation. Each player pays network fees.</p>
      {(online.error || notice) && <p role={online.error ? "alert" : "status"} className="arena-notice">{online.error || notice}</p>}{signature && <a href={explorerUrl(signature)} target="_blank" rel="noopener noreferrer" className="text-action">View your transaction</a>}
      <DepositRecovery ticket={room?.ticket} onChange={online.funding} />
    </aside>
  </div>;
}
