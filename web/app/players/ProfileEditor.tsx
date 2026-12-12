"use client";

import { useState } from "react";
import { TeamPicker } from "@/components/TeamPicker";
import { avatarTeam, type PlayerAvatar } from "@/lib/online/players";
import { normalizeUsername, usernameError } from "@/lib/profile/name";
import { playerId } from "@/lib/teams";
import styles from "./players.module.css";

type ProfileDesign = PlayerAvatar & { username: string };

export function ProfileEditor({ profile, editing = false, onSave }: {
  profile: ProfileDesign | null;
  editing?: boolean;
  onSave: (design: ProfileDesign) => Promise<unknown> | unknown;
}) {
  const [username, setUsername] = useState(profile?.username ?? "");
  const [team, setTeam] = useState(() => avatarTeam(profile ?? { player: 0, custom: null }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  return <div className={styles.editor}>
    <TeamPicker label="Profile avatar" team={team} onChange={setTeam} avatar />
    <form className={styles.fields} onSubmit={async event => {
      event.preventDefault();
      const invalid = usernameError(username);
      setError(invalid ?? "");
      if (invalid || saving) return;
      setSaving(true);
      try { await onSave({ username: normalizeUsername(username), player: playerId(team), custom: team.custom ?? null }); }
      finally { setSaving(false); }
    }}>
      <label>Username<input value={username} required minLength={3} maxLength={15} autoComplete="username" readOnly={editing}
        onChange={event => { setUsername(event.target.value); setError(""); }} /></label>
      {editing ? <small>Your username is permanent.</small> : <small>Your username becomes permanent when you register with your wallet.</small>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <button className="arena-button" type="submit" disabled={saving}>{editing ? "Save skin" : "Create profile"}</button>
    </form>
  </div>;
}
