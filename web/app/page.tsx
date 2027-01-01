"use client";
import { Award, BookOpen, ChartNoAxesColumnIncreasing, CirclePlay, ContactRound, Flame, Gamepad2, ShieldQuestion, Swords, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BigHeadSoccer, type GameMode } from "@/components/BigHeadSoccer";
import { TeamPicker } from "@/components/TeamPicker";
import { BallPicker } from "@/components/BallPicker";
import { BALL_COLOR_STORAGE_KEY, DEFAULT_BALL_COLOR, validBallColor } from "@/lib/ball-colors";
import { FootballArtwork } from "@/components/FootballArtwork";
import { SpotifyPlaylistLink } from "@/components/SpotifyPlaylistLink";
import { OnlineLobby } from "@/components/OnlineLobby";
import { playerId, TEAMS } from "@/lib/teams";
import { REGULATION_SECONDS, type CpuDifficulty } from "@/lib/soccer";
import Link from "next/link";
import { XAccountButton } from "@/components/XAccountButton";
import { usePlayerPresence } from "@/components/PlayerNavigation";
import { OnlinePlayers } from "./players/OnlinePlayers";
import { GuestOnboarding } from "./players/GuestOnboarding";
import { avatarTeam, type PlayerAvatar } from "@/lib/online/players";
import { ESCROW_PROGRAM_ID, explorerUrl } from "@/lib/solana/config";
const modes = [
  { id: "online", title: "Online Multiplayer", label: "PLAY ONLINE", description: "Find a rival. Play for SOL or for free.", icon: CirclePlay },
  { id: "solo", title: "CPU", label: "PRACTICE", description: "Warm up your feet. Take on the CPU.", icon: Gamepad2 },
  { id: "local", title: "Local 2 Player", label: "2 PLAYERS", description: "One keyboard. Two players. Game on.", icon: Users },
] as const;

type PlayMode = GameMode | "online";
type Screen = PlayMode | "games" | "how-to-play";

const screenHashes: Record<Screen, string> = {
  online: "#play", games: "#games", solo: "#practice", local: "#local", "how-to-play": "#how-to-play",
};

function linkedScreen(): Screen | null {
  const { hash, search } = window.location;
  if (hash === screenHashes.games) return "games";
  if (hash === screenHashes["how-to-play"]) return "how-to-play";
  if (hash === screenHashes.solo) return "solo";
  if (hash === screenHashes.local) return "local";
  if (hash === screenHashes.online || hash === "#juego") return "online";
  const params = new URLSearchParams(search);
  return params.has("room") || params.has("sala") || params.has("stake") ? "online" : null;
}

function scrollToScreen(screen: Screen) {
  const section = document.getElementById(screen === "games" || screen === "how-to-play" ? screen : "play");
  (section instanceof HTMLDetailsElement ? section.querySelector("summary") : section)?.focus({ preventScroll: true });
  section?.scrollIntoView({
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    block: "start",
  });
}

export default function HomePage() {
  const notifications = usePlayerPresence()?.notifications ?? 0;
  const [screen, setScreen] = useState<Screen | null>(null);
  const [ballColor, setBallColor] = useState<string>(DEFAULT_BALL_COLOR);
  const [home, setHome] = useState(TEAMS[0]);
  const [away, setAway] = useState(TEAMS[1]);
  const [match, setMatch] = useState(0);
  const [cpuDifficulty, setCpuDifficulty] = useState<CpuDifficulty>("hard");
  const [onlineWagerActive, setOnlineWagerActive] = useState(false);
  const mode = screen === "online" || screen === "solo" || screen === "local" ? screen : null;
  const showCover = screen === null || screen === "online" || screen === "games";
  const useGuestCharacter = useCallback((avatar: PlayerAvatar) => {
    const team = avatarTeam(avatar);
    setHome(team);
    setAway(opponent => opponent.name === team.name ? (team.name === TEAMS[0].name ? TEAMS[1] : TEAMS[0]) : opponent);
  }, []);

  useEffect(() => setScreen(linkedScreen()), []);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(BALL_COLOR_STORAGE_KEY);
      if (validBallColor(saved)) setBallColor(saved.toLowerCase());
    } catch { /* The match can still use the in-memory choice. */ }
  }, []);
  useEffect(() => {
    function changeScreen(event: HashChangeEvent) {
      const next = linkedScreen();
      if (next === screen) return;
      if (screen === "online" && onlineWagerActive && !window.confirm("You have a wagered game open. Leaving does not pause it and you may forfeit. Leave online mode?")) {
        window.history.replaceState(window.history.state, "", event.oldURL);
        return;
      }
      setMatch(0);
      setOnlineWagerActive(false);
      setScreen(next);
    }
    window.addEventListener("hashchange", changeScreen);
    return () => window.removeEventListener("hashchange", changeScreen);
  }, [screen, onlineWagerActive]);
  useEffect(() => {
    if (screen) scrollToScreen(screen);
  }, [screen]);

  function showScreen(next: Screen) {
    if (screen === next) scrollToScreen(next);
    window.location.hash = screenHashes[next];
  }
  function selectHome(team: typeof home) {
    setHome(team);
    if (team.name === away.name) setAway(TEAMS[(TEAMS.findIndex(club => club.name === team.name) + 1) % TEAMS.length]);
    setMatch(0);
  }
  function startCpuMatch(difficulty: CpuDifficulty) {
    setCpuDifficulty(difficulty);
    setMatch(value => value + 1);
  }
  function openImpossibleMode() {
    setCpuDifficulty("impossible");
    setMatch(0);
    showScreen("solo");
  }
  function chooseBall(color: string) {
    setBallColor(color);
    try { window.localStorage.setItem(BALL_COLOR_STORAGE_KEY, color); }
    catch { /* The match can still use the in-memory choice. */ }
  }
  const homePicker = <TeamPicker label={mode === "online" ? "Your team" : "Home"} team={home} unavailableTeam={mode === "online" ? undefined : away} onChange={selectHome} />;
  return <div className="arena football-portal" data-landing={screen === null ? "" : undefined} data-cover={showCover ? "" : undefined} data-screen={screen ?? undefined}>
    <GuestOnboarding onCharacter={useGuestCharacter} />
    {screen === null && <section className="portal-menu-stage" aria-labelledby="home-menu-title">
      <div className="portal-menu-panel">
        <label className="portal-coin-address">
          <span>Coin Address</span>
          <input type="text" inputMode="text" autoComplete="off" spellCheck={false} readOnly value="6MCtNpNWUgjR9Hw53ewu5KRj5vcvr8aQU3wvEzjzd5Lh" aria-label="Coin Address" />
        </label>
        <header className="portal-menu-heading">
          <p className="community-eyebrow">Football Heads · Solana</p>
          <h1 id="home-menu-title">Football Heads for your memecoins<span className="football-title-dot">.</span></h1>
          <p>Own the pitch. Prove your skills, climb the ranks and compete for SOL. Every match is a chance to prove yourself.</p>
        </header>
        <nav className="portal-menu-grid" aria-label="Main menu">
          <button type="button" className="portal-menu-tile portal-menu-primary" onClick={() => showScreen("online")}>
            <CirclePlay aria-hidden="true" /><strong>Play online</strong><span>Find a rival in the public lobby.</span><b>Enter lobby <span aria-hidden="true">→</span></b>
          </button>
          <Link className="portal-menu-tile" href="/players">
            <ContactRound aria-hidden="true" /><strong>My profile {notifications > 0 && <span className="player-notification" aria-label={`${notifications} requests`}>{notifications}</span>}</strong><span>Meet players, chat and send challenges.</span><b>Open players <span aria-hidden="true">→</span></b>
          </Link>
          <Link className="portal-menu-tile portal-menu-rewards" href="/leaderboard">
            <Award aria-hidden="true" /><strong>Rewards & leaderboard</strong><span>See weekly SOL rankings and reward details.</span><b>View rankings <span aria-hidden="true">→</span></b>
          </Link>
          <button type="button" className="portal-menu-tile" onClick={() => showScreen("games")}>
            <Gamepad2 aria-hidden="true" /><strong>Practice for free</strong><span>Choose CPU or local two-player mode.</span><b>Choose a mode <span aria-hidden="true">→</span></b>
          </button>
          <button type="button" className="portal-menu-tile portal-menu-challenge" onClick={openImpossibleMode}>
            <Swords aria-hidden="true" /><strong>Impossible mode</strong><span>Take on the toughest CPU challenge.</span><b>Accept challenge <span aria-hidden="true">→</span></b>
          </button>
          <Link className="portal-menu-tile" href="/dashboard">
            <ChartNoAxesColumnIncreasing aria-hidden="true" /><strong>Live dashboard</strong><span>Explore match activity and top wagerers.</span><b>Open dashboard <span aria-hidden="true">→</span></b>
          </Link>
          <TeamPicker label="Character" team={home} onChange={selectHome} menuTile />
          <BallPicker color={ballColor} onChange={chooseBall} menuTile />
          <button type="button" className="portal-menu-tile" onClick={() => showScreen("how-to-play")}>
            <BookOpen aria-hidden="true" /><strong>How to play</strong><span>Controls, match timing and online rules.</span><b>Learn the game <span aria-hidden="true">→</span></b>
          </button>
        </nav>
        <nav className="portal-menu-footer" aria-label="More information">
          <Link href="/terms"><ShieldQuestion aria-hidden="true" />Rules & fees</Link>
          <Link href="/contact">Contact</Link>
          <XAccountButton label="Follow us on X" />
        </nav>
      </div>
      <div className="portal-menu-live" aria-label="Live community activity">
        <OnlinePlayers />
      </div>
    </section>}
    {showCover && screen !== null && <section className="portal-intro community-intro">
      <div className="community-intro-copy">
        <p className="community-eyebrow">Football Heads · Solana</p>
        <h1 className="text-balance">Football Heads for your memecoins<span className="football-title-dot">.</span></h1>
        <p>Own the pitch. Prove your skills, climb the ranks and compete for SOL. Every match is a chance to prove yourself.</p>
        <div className="community-actions">
          <button type="button" className="arena-button" onClick={() => showScreen("online")}>Play online</button>
          <button type="button" className="arena-button secondary" onClick={() => showScreen("games")}>Practice for free</button>
        </div>
        <div className="community-match-facts"><span>{REGULATION_SECONDS}-second rounds</span><span>4% deposit fee</span><span>On-chain prizes</span></div>
        <SpotifyPlaylistLink />
      </div>
    </section>}
    {screen === "games" && <section id="games" tabIndex={-1} aria-label="Choose a game mode">
      <aside className="play-disclosure" aria-label="Online play terms"><span className="adult-label">18+</span><div><strong>Clear stakes. Clear rules.</strong><p>Equal SOL stakes · 4% per deposit · Prize to the winner's wallet</p></div><nav aria-label="Before you play"><Link href="/terms">Rules & fees</Link><Link href="/privacy">Privacy</Link><Link href="/legal">Legal information</Link>{ESCROW_PROGRAM_ID && <a href={explorerUrl(ESCROW_PROGRAM_ID,"address")} target="_blank" rel="noopener noreferrer">View contract</a>}</nav></aside>
      <nav className="mode-catalog" aria-label="Game modes">{modes.map((item) => <button key={item.id} type="button" className={`football-mode-card${item.id === "solo" ? " selected" : ""}`} onClick={() => showScreen(item.id)}><div className="mode-card-art"><FootballArtwork mode={item.id} /><span className="mode-card-tag"><item.icon size={14} aria-hidden="true" />{item.label}</span></div><div className="mode-card-copy"><div><h2>{item.title}</h2><span className="mode-selected">Play</span></div><p>{item.description}</p></div></button>)}</nav>
    </section>}
    {mode && <section id="play" tabIndex={-1}><div className="arena-toolbar portal-play-toolbar">
      <h2>{mode === "online" ? "Online lobby" : mode === "solo" ? "Practice against the CPU" : "Local multiplayer"}</h2>
      <div className="match-appearance">{homePicker}<BallPicker color={ballColor} onChange={chooseBall} /></div>
    </div>
        {mode === "online" ? <OnlineLobby team={playerId(home)} custom={home.custom} ballColor={ballColor} onWagerActive={setOnlineWagerActive} /> : (
          <section className="practice-stage">
            <div className="practice-toolbar">
              <TeamPicker label={mode === "solo" ? "CPU team" : "Away"} team={away} unavailableTeam={home} onChange={(team) => { setAway(team); setMatch(0); }} />
              {mode === "solo" ? <div className="cpu-difficulty">
                <div className="cpu-difficulty-actions" role="group" aria-label="CPU difficulty">
                  <button type="button" className="arena-button" aria-pressed={cpuDifficulty === "hard"} onClick={() => startCpuMatch("hard")}>Hard</button>
                  <button type="button" className="arena-button cpu-impossible" aria-pressed={cpuDifficulty === "impossible"} onClick={() => startCpuMatch("impossible")}><Flame size={17} aria-hidden="true" />Impossible</button>
                </div>
                <p>{cpuDifficulty === "hard" ? "A competitive match with room to counterattack." : "Elite reactions, faster runs and powerful shots."}</p>
              </div> : <button type="button" className="arena-button" onClick={() => setMatch((value) => value + 1)}>{match ? "Rematch" : "Play"}</button>}
            </div>
            <BigHeadSoccer key={`${match}-${mode}-${playerId(home)}-${playerId(away)}`} active={match > 0} mode={mode} difficulty={mode === "solo" ? cpuDifficulty : undefined} home={home} away={away} ballColor={ballColor} onStart={() => setMatch((value) => value + 1)} />
          </section>
        )}
      </section>}
    {screen === "how-to-play" && <details open id="how-to-play" className="arena-rules"><summary>How to play</summary><div><p>Move with A / D, jump with W and shoot with F. On mobile, use the on-screen controls.</p><p>Player two: arrow keys to move and jump. Press M to shoot.</p><p>Regulation lasts {REGULATION_SECONDS} seconds. Online draws go to golden goal: the next goal wins. Disconnected players have 30 seconds to return before forfeiting.</p><p>For wagers, both players deposit the same amount and pay their deposit network fees. A 4% fee is collected from each deposit and the rest forms the prize. The fee is not refunded on cancellation. Prizes go to the winner's wallet automatically when available. The winner can sign a claim if automatic payment is unavailable.</p></div></details>}
  </div>;
}
