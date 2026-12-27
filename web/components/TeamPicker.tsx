"use client";

import { ArrowLeft, ArrowRight, Check, Shirt, Sparkles, UserPen, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { drawPlayer } from "./BigHeadSoccer";
import type { Team } from "@/lib/soccer";
import { CLUB_ROSTERS, MEMECOIN_STARS, MEMECOIN_STARS_NAME, TEAMS } from "@/lib/teams";
import { CUSTOM_TEAM_ID, CUSTOM_TEAM_NAME, customTeam } from "@/lib/custom-team";
import { CustomTeamEditor } from "./CustomTeamEditor";

const skillLabels = ["Speed", "Jump", "Kick power"] as const;

export function TeamPortrait({ team, branded = false }: { team: Team; branded?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (!element || !ctx) return;
    const density = Math.min(2, window.devicePixelRatio || 1);
    const width = team.custom || team.mascot ? 110 : 88;
    element.width = Math.round(width * density);
    const height = team.mascot === "trump" ? 150 : team.mascot ? 138 : team.custom ? 128 : 116;
    element.height = Math.round(height * density);
    ctx.setTransform(element.width / width, 0, 0, element.height / height, 0, 0);
    drawPlayer(ctx, {
      ...team, side: 0, x: width / 2, y: height - 2, vx: 0, vy: 0,
      jumpHeld: false, kickTime: 0, kickCooldown: 0, kickHit: false,
    });
  }, [team]);

  return (
    <span className={`team-portrait${branded ? " team-portrait-branded" : ""}${team.mascot === "trump" ? " team-portrait-trump" : ""}`} style={{ "--portrait-color": team.color } as CSSProperties}>
      {branded && <span className="team-portrait-brand" aria-hidden="true"><span>FOOTBALL</span>{" "}<span>HEADS</span></span>}
      <canvas ref={canvas} width={88} height={116} aria-hidden="true" />
    </span>
  );
}

export function TeamPicker({ label, team, unavailableTeam, onChange, avatar = false, menuTile = false }: {
  label: string;
  team: Team;
  unavailableTeam?: Team;
  onChange: (team: Team) => void;
  avatar?: boolean;
  menuTile?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [clubIndex, setClubIndex] = useState<number | null>(null);
  const [previewSlot, setPreviewSlot] = useState(0);
  const [showMemecoins, setShowMemecoins] = useState(false);
  const editingCustom = clubIndex === CUSTOM_TEAM_ID;
  const customUnavailable = unavailableTeam?.name === CUSTOM_TEAM_NAME;
  const roster = clubIndex === null ? undefined : CLUB_ROSTERS[clubIndex];
  const preview = roster?.[previewSlot];
  const pickerTitle = avatar ? "Choose a profile character" : label === "Your team" ? "Choose your club" : label === "CPU team" ? "Choose the CPU club" : `Choose the ${label.toLowerCase()} club`;

  function openRoster() {
    setClubIndex(null);
    setShowMemecoins(false);
    dialog.current?.showModal();
    dialog.current?.scrollTo(0, 0);
    setOpen(true);
  }

  return (
    <>
      <button type="button" className={`team-pick-trigger${menuTile ? " portal-menu-tile portal-menu-picker portal-menu-stars" : ""}`} aria-label={menuTile ? MEMECOIN_STARS_NAME : avatar ? `${label}: ${team.playerName ?? team.name}. Change avatar` : `${label}: ${team.name}. Change team`} aria-haspopup="dialog" onClick={openRoster}>
        {menuTile ? <>
          <span className="portal-stars-portrait" aria-hidden="true"><TeamPortrait team={MEMECOIN_STARS[3].skin} /></span>
          <span className="portal-stars-icon"><Sparkles size={25} aria-hidden="true" /></span>
          <strong>{MEMECOIN_STARS_NAME}</strong>
          <ArrowRight className="portal-stars-arrow" size={17} aria-hidden="true" />
        </> : <>
          <TeamPortrait team={team} />
          <span className="team-pick-copy">
            <span className="team-pick-label">{label}</span>
            <strong>{team.name}</strong>
            <span className="team-pick-player">{team.playerName}</span>
          </span>
          <ArrowRight className="team-pick-arrow" size={17} aria-hidden="true" />
        </>}
      </button>
      <dialog className="team-roster-dialog" ref={dialog} aria-labelledby={titleId} onClose={() => setOpen(false)} onClick={event => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}>
        <div className="team-roster-header">
          <div className="team-roster-heading">
            {(preview || editingCustom || showMemecoins) && <button type="button" className="team-roster-close" aria-label="Back to clubs" onClick={() => { setClubIndex(null); setShowMemecoins(false); }} autoFocus><ArrowLeft size={19} aria-hidden="true" /></button>}
            <h2 id={titleId}>{showMemecoins ? MEMECOIN_STARS_NAME : editingCustom ? CUSTOM_TEAM_NAME : preview?.skin.name ?? pickerTitle}</h2>
          </div>
          <button type="button" className="team-roster-close" aria-label="Close team picker" onClick={() => dialog.current?.close()}><X size={21} aria-hidden="true" /></button>
        </div>
        {open && roster && preview && (
          <div className="club-lineup">
            <ul className="club-player-list" aria-label="Available players">
              {roster.map((player, index) => (
                <li key={player.id}>
                  <button type="button" className="club-player" aria-pressed={preview.id === player.id} onClick={() => setPreviewSlot(index)}>
                    <TeamPortrait team={player.skin} />
                    <span><strong>{player.skin.playerName}</strong><small>{player.position} · #{player.skin.jerseyNumber}</small></span>
                  </button>
                </li>
              ))}
            </ul>
            <section className="club-player-preview" aria-label="Player preview">
              <TeamPortrait team={preview.skin} branded />
              <div><h3>{preview.skin.playerName}</h3><p>{preview.position} · #{preview.skin.jerseyNumber}</p></div>
              <div className="club-player-skills" aria-label="Player ratings">
                {skillLabels.map((skill, i) => <label key={skill}>
                  <span>{skill}<strong>{preview.skills[i]}/10</strong></span>
                  <meter min={0} max={10} value={preview.skills[i]} />
                </label>)}
              </div>
              <p className="club-ratings-note">Profile ratings · All skins play by the same rules</p>
              <button type="button" className="arena-button" onClick={() => {
                onChange(preview.skin);
                dialog.current?.close();
              }}>{avatar ? `Use ${preview.skin.playerName} as avatar` : `Play with ${preview.skin.playerName}`}</button>
            </section>
          </div>
        )}
        {open && editingCustom && <CustomTeamEditor initial={team.custom} submitLabel={avatar ? "Use custom avatar" : undefined}
          preview={design => <TeamPortrait team={customTeam(design)} branded />}
          onChoose={design => { onChange(customTeam(design)); dialog.current?.close(); }} />}
        {open && showMemecoins && <div className="team-roster-grid memecoin-roster">
          {MEMECOIN_STARS.map(({ id, skin, ticker }) => (
            <button type="button" key={id} className={`team-roster-card memecoin-character${skin.mascot === "triple-t" ? " memecoin-featured" : ""}`} disabled={unavailableTeam?.name === skin.name}
              aria-pressed={team.name === skin.name} onClick={() => { onChange(skin); dialog.current?.close(); }}>
              <TeamPortrait team={skin} branded />
              <strong className="team-roster-card-name">{skin.name}</strong>
              <span className="memecoin-ticker">${ticker}</span>
              {skin.mascot === "triple-t" && <span className="memecoin-award">Coin of the Year</span>}
              {unavailableTeam?.name === skin.name && <span className="team-roster-unavailable">Already chosen</span>}
            </button>
          ))}
        </div>}
        {open && !roster && !editingCustom && !showMemecoins && (
          <div className="team-roster-grid">
            <button type="button" className="team-roster-card memecoin-stars-card" data-team={MEMECOIN_STARS_NAME} onClick={() => {
              setShowMemecoins(true);
              dialog.current?.scrollTo(0, 0);
            }}>
              <span className="club-roster-icon"><Sparkles size={25} aria-hidden="true" /></span>
              <span className="team-roster-card-name">{MEMECOIN_STARS_NAME}</span>
              {team.mascot ? <Check className="team-roster-check" size={17} aria-hidden="true" /> : <ArrowRight className="team-roster-check" size={17} aria-hidden="true" />}
            </button>
            <button type="button" className="team-roster-card custom-team-card" data-team={CUSTOM_TEAM_NAME} disabled={customUnavailable} onClick={() => {
              setClubIndex(CUSTOM_TEAM_ID);
              dialog.current?.scrollTo(0, 0);
            }}>
              <span className="club-roster-icon"><UserPen size={26} aria-hidden="true" /></span>
              <span className="team-roster-card-name">{CUSTOM_TEAM_NAME}</span>
              {team.custom && <Check className="team-roster-check" size={17} aria-hidden="true" />}
              {customUnavailable && <span className="team-roster-unavailable">Already chosen</span>}
            </button>
            {TEAMS.map((club, index) => {
              const selected = team.name === club.name;
              const unavailable = unavailableTeam?.name === club.name;
              return (
                <button
                  key={club.name}
                  type="button"
                  className="team-roster-card"
                  data-team={club.name}
                  aria-label={`View ${club.name} players${unavailable ? ", already chosen" : ""}`}
                  disabled={unavailable}
                  onClick={() => {
                    setPreviewSlot(Math.max(0, CLUB_ROSTERS[index].findIndex(player => player.skin === team)));
                    setClubIndex(index);
                    dialog.current?.scrollTo(0, 0);
                  }}
                >
                  <span className="club-roster-icon" style={{ "--club-color": club.color } as CSSProperties}><Shirt size={26} aria-hidden="true" /></span>
                  <span className="team-roster-card-name">{club.name}</span>
                  {selected && <Check className="team-roster-check" size={17} aria-hidden="true" />}
                  {unavailable && <span className="team-roster-unavailable">Already chosen</span>}
                </button>
              );
            })}
          </div>
        )}
      </dialog>
    </>
  );
}
