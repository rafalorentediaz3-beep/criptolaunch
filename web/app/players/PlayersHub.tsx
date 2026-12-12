"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { SolanaSignInInput } from "@solana/wallet-standard-features";
import { useSolanaWallet } from "@/components/SolanaWalletProvider";
import { SolanaWalletButton } from "@/components/SolanaWalletButton";
import { TeamPortrait } from "@/components/TeamPicker";
import { formatSol, formatSolDisplay } from "@/lib/solana/amounts";
import { readGuestProfile } from "@/lib/online/guest-profile";
import { avatarTeam, type PlayerCard, type PlayerDirectory } from "@/lib/online/players";
import { PLAYERS_API, PLAYER_PROFILE_UPDATED, challengeLobbyLink, playerAction, playerLink, playersRequest } from "@/lib/online/players-client";
import { PlayerChat } from "./PlayerChat";
import { ProfileEditor } from "./ProfileEditor";
import styles from "./players.module.css";

type Action = (data: { action: string; [field: string]: unknown }, success?: string) => Promise<boolean>;

function RankBadge({ level }: { level: number }) {
  return <span className={styles.rankBadge} aria-hidden="true">
    <img src={`/images/ranks/${String(level).padStart(2, "0")}.svg`} alt="" />
  </span>;
}
function OnlineStatus({ online }: { online: boolean }) {
  return <span className={online ? styles.online : styles.offline}>{online ? "Online" : "Offline"}</span>;
}

function PlayerName({ player }: { player: PlayerCard }) {
  return <Link className={styles.playerName} href={playerLink(player.username)}>
    <TeamPortrait team={avatarTeam(player.avatar)} /><strong>@{player.username}</strong><OnlineStatus online={player.online} />
  </Link>;
}

function ChallengeForm({ username, onAction, onSent }: { username: string; onAction: Action; onSent: () => void }) {
  const [stake, setStake] = useState("0.01");
  const [sending, setSending] = useState(false);
  return <section className={styles.challengeForm} aria-label={`Challenge @${username}`}>
    <h3>Challenge @{username}</h3>
    <form className={styles.inlineForm} onSubmit={async event => {
      event.preventDefault(); setSending(true);
      try { if (await onAction({ action: "challenge", username, stake }, "Challenge sent.")) onSent(); }
      finally { setSending(false); }
    }}>
      <label>SOL per player<input required inputMode="decimal" value={stake} maxLength={25} onChange={event => setStake(event.target.value.replace(",", "."))} /></label>
      <button className="arena-button" type="submit" disabled={sending}>Send challenge</button>
    </form>
  </section>;
}

function Inbox({ data, onAction }: { data: PlayerDirectory; onAction: Action }) {
  const router = useRouter();
  return <div className={styles.inbox}>
    {data.incoming.length > 0 && <section><h3>Friend requests</h3><ul>{data.incoming.map(player => <li key={player.username}>
      <PlayerName player={player} /><div className={styles.actions}>
        <button type="button" className="arena-button" onClick={() => void onAction({ action: "acceptFriend", username: player.username }, "Friend added.")}>Accept</button>
        <button type="button" className="arena-button secondary" onClick={() => void onAction({ action: "removeFriend", username: player.username })}>Decline</button>
      </div>
    </li>)}</ul></section>}
    <section><h3>Challenges</h3>{data.challenges.length ? <ul>{data.challenges.map(challenge => <li key={challenge.id}>
      <PlayerName player={challenge.player} /><p>{formatSol(challenge.stake)} SOL per player</p>
      {challenge.state === "pending" ? challenge.outgoing ? <p>Waiting for a reply</p> : <div className={styles.actions}>
        <button type="button" className="arena-button" onClick={async () => {
          if (await onAction({ action: "acceptChallenge", id: challenge.id }, "Challenge accepted.")) router.push(challengeLobbyLink(challenge.id, formatSol(challenge.stake), true));
        }}>Accept</button>
        <button type="button" className="arena-button secondary" onClick={() => void onAction({ action: "declineChallenge", id: challenge.id })}>Decline</button>
      </div> : challenge.room ? <Link className="arena-button" href={`/?room=${challenge.room}#play`}>{challenge.outgoing ? "Open room" : "Join challenge"}</Link>
        : <Link className="arena-button" href={challengeLobbyLink(challenge.id, formatSol(challenge.stake), !challenge.outgoing)}>{challenge.outgoing ? "Open challenge room" : "Go to online lobby"}</Link>}
    </li>)}</ul> : <p>No open challenges.</p>}</section>
  </div>;
}

export function PlayersHub({ username, initialPanel, openWallet = false }: {
  username?: string; initialPanel?: "chat" | "challenge"; openWallet?: boolean;
}) {
  const { account, signIn, busy } = useSolanaWallet();
  const wallet = account?.address;
  const [loaded, setLoaded] = useState<{ wallet?: string; data: PlayerDirectory }>();
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState(false);
  const [panel, setPanel] = useState(initialPanel);
  const [chatWith, setChatWith] = useState<string>();
  const [authenticating, setAuthenticating] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<ReturnType<typeof readGuestProfile>>(null);
  useEffect(() => setDraft(readGuestProfile()), []);
  const data = loaded?.wallet === wallet ? loaded?.data : undefined;
  const profile = data?.profile;
  const external = profile && profile.username !== data?.me?.username;
  useEffect(() => {
    if (initialPanel === "chat" && profile && !chatWith) setChatWith(profile.id);
  }, [initialPanel, profile, chatWith]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const query = new URLSearchParams({ ...(wallet && { wallet }), ...(username && { username }), q: search });
    async function refresh() {
      try {
        const data = await playersRequest<PlayerDirectory>(`${PLAYERS_API}?${query}`, { signal: controller.signal });
        if (!controller.signal.aborted) { setLoaded({ wallet, data }); setOffline(false); }
      } catch { if (!controller.signal.aborted) setOffline(true); }
      finally { if (!controller.signal.aborted) timer = window.setTimeout(refresh, 4000); }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [wallet, username, search, revision]);

  const refresh = useCallback(() => {
    setRevision(value => value + 1);
    window.dispatchEvent(new Event(PLAYER_PROFILE_UPDATED));
  }, []);

  async function enter() {
    if (!wallet || authenticating || busy) return;
    setAuthenticating(true); setError("");
    try {
      const { input } = await playerAction<{ input: SolanaSignInInput }>(wallet, { action: "begin" });
      const signed = await signIn(input);
      await playerAction(wallet, { action: "signIn", nonce: input.nonce, signedMessage: Array.from(signed.signedMessage),
        signature: Array.from(signed.signature), format: signed.signedMessageFormat });
      refresh();
      if (draft) {
        const accountData = await playersRequest<PlayerDirectory>(`${PLAYERS_API}?${new URLSearchParams({ wallet })}`);
        if (accountData.signedIn && !accountData.me) {
          await playerAction(wallet, { action: "profile", ...draft, onlyIfNew: true });
          setStatus("Profile published.");
          refresh();
        }
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not sign in."); }
    finally { setAuthenticating(false); }
  }

  const act: Action = async (action, success) => {
    if (!wallet) return false;
    setError(""); setStatus("");
    try {
      await playerAction(wallet, action);
      if (action.action === "profile") setEditing(false);
      if (success) setStatus(success);
      refresh(); return true;
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not complete the action."); return false; }
  };

  return <div className={styles.page}>
    <header className={styles.title}>
      <div>{username && <Link className="text-action" href="/players">Online players</Link>}
        <h1>{profile ? `@${profile.username}` : username ? `@${username}` : "Online players"}</h1></div>
      <Link className="arena-button secondary" href="/#play">Online lobby</Link>
    </header>
    {offline && <p className={styles.error} role="alert">Players is temporarily unavailable.</p>}
    {status && <p className={styles.feedback} role="status">{status}</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.layout}>
      <div className={styles.main}>
        {username ? profile ? <section className={styles.panel} aria-label="Player profile">
          <div className={styles.profile}>
            <TeamPortrait team={avatarTeam(profile.avatar)} branded />
            <div className={styles.profileInfo}><OnlineStatus online={profile.online} />
              <dl className={styles.stats}>
                <div><dt>Online goals</dt><dd>{profile.goals}</dd></div>
                <div><dt>Total SOL staked</dt><dd title={`${formatSol(profile.stakedLamports)} SOL`}>{formatSolDisplay(profile.stakedLamports)} SOL</dd></div>
                <div><dt>Friends</dt><dd>{profile.friends.length}</dd></div>
              </dl>
              <div className={styles.rankStat}>
                <RankBadge level={profile.rankLevel} />
                <div className={styles.rankCopy}>
                  <dl><dt>Rank</dt><dd>{profile.rank}</dd></dl>
                </div>
              </div>
              {external && data?.me && <div className={styles.actions}>
                <button type="button" className="arena-button" onClick={() => setPanel("challenge")}>Challenge</button>
                <button type="button" className="arena-button secondary" onClick={() => { setChatWith(profile.id); setPanel("chat"); }}>Message</button>
                {data.incoming.some(friend => friend.username === username) ? <button type="button" className="arena-button secondary" onClick={() => void act({ action: "acceptFriend", username }, "Friend added.")}>Accept request</button>
                  : data.outgoing.some(friend => friend.username === username) ? <button type="button" className="arena-button secondary" onClick={() => void act({ action: "removeFriend", username })}>Cancel request</button>
                  : data.friends.some(friend => friend.username === username) ? <button type="button" className="arena-button secondary" onClick={() => void act({ action: "removeFriend", username }, "Friend removed.")}>Remove friend</button>
                  : <button type="button" className="arena-button secondary" onClick={() => void act({ action: "friend", username }, "Friend request sent.")}>Add friend</button>}
              </div>}
            </div>
          </div>
          {external && wallet && data?.me && panel === "challenge" && <ChallengeForm username={profile.username} onAction={act}
            onSent={() => { setChatWith(profile.id); setPanel("chat"); }} />}
          {external && wallet && data?.me && panel === "chat" && chatWith === profile.id &&
            <PlayerChat key={`${wallet}:${profile.id}`} username={profile.username} recipientId={profile.id} wallet={wallet} />}
          <h2>Friends</h2>
          {profile.friends.length ? <ul className={styles.handleList}>{profile.friends.map(friend => <li key={friend.username}><Link href={playerLink(friend.username)}>@{friend.username}</Link></li>)}</ul> : <p>No friends yet.</p>}
        </section> : <section className={styles.panel}><p>{data ? "This player profile could not be found." : "Loading player…"}</p></section>
          : <section className={styles.panel} aria-label="Online player directory">
            <label className={styles.search}>Find an online player<input type="search" value={search} maxLength={40} placeholder="Search usernames" onChange={event => setSearch(event.target.value)} /></label>
            {data?.players.length ? <ul className={styles.directory}>{data.players.map(player => <li key={player.id}>
              <PlayerName player={player} />
              <div className={styles.playerActions}>
                {player.id === data.me?.id ? <>
                  <button className="arena-button secondary" type="button" disabled title="You cannot challenge yourself.">Challenge</button>
                  <button className="arena-button secondary" type="button" disabled title="You cannot chat with yourself.">Chat</button>
                </> : <>
                  <Link href={`${playerLink(player.username)}?challenge=1`} className="arena-button secondary" aria-label={`Challenge @${player.username}`}>Challenge</Link>
                  <Link href={`${playerLink(player.username)}?chat=1`} className="arena-button secondary" aria-label={`Chat with @${player.username}`}>Chat</Link>
                </>}
              </div>
            </li>)}</ul> : <p>{data ? search ? "No online players match your search." : "No players are online right now." : "Loading players…"}</p>}
          </section>}
      </div>
      <aside className={styles.panel} aria-label="Your player account">
        <h2>Your player profile</h2>
        {!wallet ? <><p>{draft ? `Connect your wallet to publish @${draft.username}.` : "Connect your wallet to create a public profile, add friends and challenge players."}</p><SolanaWalletButton initiallyOpen={openWallet} /></>
          : !data?.signedIn ? <button type="button" className="arena-button" disabled={busy || authenticating} onClick={() => void enter()}>{authenticating ? "Check your wallet…" : draft ? "Sign in and publish profile" : "Sign in with wallet"}</button>
          : <>
            {data.me && !editing ? <div className={styles.actions}><Link href={playerLink(data.me.username)}>@{data.me.username}</Link><button type="button" className="text-action" onClick={() => setEditing(true)}>Edit profile</button></div>
              : <ProfileEditor key={wallet} profile={data.me ? { ...data.me.avatar, username: data.me.username } : draft} editing={!!data.me}
                onSave={design => act({ action: "profile", ...design }, data.me ? "Skin saved." : "Profile saved.")} />}
            {data.me && <Inbox data={data} onAction={act} />}
          </>}
      </aside>
    </div>
  </div>;
}
