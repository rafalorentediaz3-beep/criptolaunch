"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { hasRememberedSolanaWallet, useSolanaWallet } from "@/components/SolanaWalletProvider";
import { usePlayerPresence } from "@/components/PlayerNavigation";
import { TeamPortrait } from "@/components/TeamPicker";
import { avatarTeam, type PlayerAvatar } from "@/lib/online/players";
import { readGuestProfile, saveGuestProfile } from "@/lib/online/guest-profile";
import { ProfileEditor } from "./ProfileEditor";
import styles from "./players.module.css";

export function GuestOnboarding({ onCharacter }: { onCharacter: (avatar: PlayerAvatar) => void }) {
  const { account } = useSolanaWallet();
  const registered = usePlayerPresence()?.me;
  const registeredSkin = registered ? JSON.stringify(registered.avatar) : null;
  const dialog = useRef<HTMLDialogElement>(null);
  const [profile, setProfile] = useState<ReturnType<typeof readGuestProfile>>(null);

  useEffect(() => {
    if (registeredSkin) {
      onCharacter(JSON.parse(registeredSkin) as PlayerAvatar);
      dialog.current?.close();
      return;
    }
    if (account) { dialog.current?.close(); return; }
    const saved = readGuestProfile();
    if (saved) {
      onCharacter(saved);
      return;
    }
    if (hasRememberedSolanaWallet() || window.location.hash || window.location.search) return;
    const timer = window.setTimeout(() => {
      if (!window.location.hash && !window.location.search && !dialog.current?.open) dialog.current?.showModal();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [account, onCharacter, registeredSkin]);

  return <dialog ref={dialog} className={styles.onboarding} aria-labelledby="guest-profile-title">
    {profile ? <>
      <div className={styles.onboardingIdentity}><TeamPortrait team={avatarTeam(profile)} /><strong>@{profile.username}</strong></div>
      <h2 id="guest-profile-title">Connect your wallet?</h2>
      <p>Connect to publish your profile, chat and send challenges. You can play the free games without a wallet.</p>
      <div className={styles.actions}>
        <Link className="arena-button" href="/players?connect=1" onClick={() => dialog.current?.close()}>Yes, connect wallet</Link>
        <button className="arena-button secondary" type="button" onClick={() => dialog.current?.close()}>No, play for free</button>
      </div>
    </> : <>
      <h2 id="guest-profile-title">Create your Football Heads profile</h2>
      <p>Choose a username and pick or create your own character.</p>
      <ProfileEditor profile={null} onSave={design => {
        const saved = saveGuestProfile(design);
        onCharacter(saved);
        setProfile(saved);
      }} />
    </>}
  </dialog>;
}
